import express from 'express';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { PrismaClient } from '@prisma/client';
import { createInterface } from 'node:readline';
import { stdin } from 'node:process';
import { performance } from 'node:perf_hooks';
import Task from '../models/Task.js';
import UserStats from '../models/UserStats.js';
import ProductivityScore from '../models/ProductivityScore.js';
import CompletionStreak from '../models/CompletionStreak.js';
import CompletionTime from '../models/CompletionTime.js';
import Badge from '../models/Badge.js';
import {
  updateProductivityOnTaskCreate as updateMongoProductivityOnTaskCreate,
  updateProductivityOnTaskComplete as updateMongoProductivityOnTaskComplete
} from '../utils/productivityManager.js';
import {
  updateCompletionStreak as updateMongoCompletionStreak,
  storeCompletionTime as storeMongoCompletionTime
} from '../utils/analyticsManager.js';
import { updateBadgeOnTaskComplete as updateMongoBadgeOnTaskComplete } from '../utils/badgeManager.js';
import {
  updateStatsOnTaskCreate,
  updateStatsOnTaskComplete,
  updateProductivityOnTaskCreate,
  updateProductivityOnTaskComplete,
  updateCompletionStreak,
  storeCompletionTime,
  updateBadgeOnTaskComplete
} from '../utils/prismaEngagement.js';
import { serializeTask } from '../utils/apiSerializers.js';
import {
  getBenchmarkSettings,
  getMongoBenchmarkUri,
  getPostgresBenchmarkUrl
} from './config.js';
import { readTaskBatches } from './readDataset.js';
import { createWriteSupportSchema, dropWriteSupportSchema } from './apiWriteSchema.js';

const POOL_SIZE = 20;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MODELS = [UserStats, ProductivityScore, CompletionStreak, CompletionTime, Badge];
const FIXTURE_PREFIX = 'bench-write-';
const WORKLOADS = ['distributed-user', 'hot-user'];

function argument(name) {
  return process.argv.find(value => value.startsWith(`--${name}=`))?.split('=')[1];
}

function withMongoPoolSize(uri) {
  const parsed = new URL(uri);
  parsed.searchParams.set('maxPoolSize', String(POOL_SIZE));
  return parsed.toString();
}

function withPostgresPoolSize(uri) {
  const parsed = new URL(uri);
  parsed.searchParams.set('connection_limit', String(POOL_SIZE));
  return parsed.toString();
}

function validRunId(value) {
  return typeof value === 'string' && /^[a-f\d]{12}$/i.test(value);
}

function validUserId(value) {
  return typeof value === 'string' && /^bench-write-[a-f\d]{12}-\d{4}$/i.test(value);
}

function createUserIds(runId, count) {
  return Array.from({ length: count }, (_value, index) =>
    `${FIXTURE_PREFIX}${runId}-${String(index).padStart(4, '0')}`
  );
}

function createWeekRange(dateValue, database) {
  const date = new Date(dateValue);
  const weekStart = database === 'mongo'
    ? new Date(date.getTime())
    : new Date(date.getTime() - ((date.getDay() + 6) % 7) * 86400000);
  if (database === 'mongo') {
    weekStart.setDate(date.getDate() - date.getDay() + 1);
  }
  weekStart.setHours(0, 0, 0, 0);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  weekEnd.setHours(23, 59, 59, 999);
  return { weekStart, weekEnd };
}

function createDailyScores(tasks, operation) {
  const scores = Object.fromEntries(WEEKDAYS.map(day => [day, { completed: 0, total: 0 }]));
  if (operation === 'complete') {
    for (const task of tasks) {
      const day = new Date(task.dueDate).toLocaleDateString('en-US', { weekday: 'long' });
      scores[day].total += 1;
    }
  }
  return scores;
}

function createRequestUsers(runId, count, workload) {
  const ids = createUserIds(runId, count);
  if (workload === 'hot-user') return Array(count).fill(ids[0]);
  return ids;
}

function taskInCurrentWeek(task) {
  const taskDate = new Date(task.dueDate);
  const { weekStart } = createWeekRange(new Date(), 'mongo');
  weekStart.setDate(weekStart.getDate() + ((taskDate.getDay() + 6) % 7));
  weekStart.setHours(
    taskDate.getHours(),
    taskDate.getMinutes(),
    taskDate.getSeconds(),
    taskDate.getMilliseconds()
  );
  return { dueDate: weekStart };
}

async function updateBenchmarkMongoStats(userId, task, operation) {
  try {
    const stats = await UserStats.findOne({ user: userId });
    if (!stats) throw new Error(`Missing benchmark stats for ${userId}`);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let daily = stats.dailyStats.find(entry => entry.date.getTime() === today.getTime());
    if (!daily) {
      stats.dailyStats.push({
        date: today,
        tasksAssigned: 0,
        tasksCompleted: 0,
        tasksOverdue: 0,
        categoryStats: {}
      });
      daily = stats.dailyStats[stats.dailyStats.length - 1];
    }

    if (operation === 'create') {
      stats.totalTasksAssigned += 1;
      daily.tasksAssigned += 1;
      if (task.category) {
        daily.categoryStats.set(
          task.category,
          (daily.categoryStats.get(task.category) ?? 0) + 1
        );
      }
    } else {
      stats.totalTasksCompleted += 1;
      daily.tasksCompleted += 1;
      if (task.category) {
        stats.categoryCompletions.set(
          task.category,
          (stats.categoryCompletions.get(task.category) ?? 0) + 1
        );
      }
    }

    stats.lastUpdated = new Date();
    await stats.save();
    return null;
  } catch (error) {
    return diagnosticError(error);
  }
}

function createInitialBadge() {
  return {
    taskCompletionBadge: {
      currentLevel: 0,
      currentProgress: 0,
      nextMilestone: 5,
      badgeName: 'Task Initiate',
      badgeEmoji: '🐣',
      earned: false
    },
    streakBadge: {
      currentLevel: 0,
      currentProgress: 0,
      nextMilestone: 7,
      badgeName: 'Focus Streak',
      badgeEmoji: '🔥',
      earned: false
    },
    totalTasksCompleted: 0,
    currentStreak: 0,
    badgesEarned: []
  };
}

function createTaskPayload(task, user) {
  return {
    title: task.title,
    description: task.description,
    dueDate: task.dueDate,
    dueTime: task.dueTime,
    priority: task.priority ?? 'medium',
    category: task.category,
    tags: task.tags ?? [],
    estimatedTime: task.estimatedTime,
    completed: false,
    completedAt: null,
    user,
    overdueNotificationSent: false,
    lastNotificationSent: null,
    createdAt: task.createdAt,
    updatedAt: new Date()
  };
}

function parseCreateBody(body, userId) {
  const { title, description, dueDate, dueTime, priority, tags, estimatedTime, category } = body;
  if (!title || !dueDate || !dueTime || !category) {
    throw new Error('Missing required task fields');
  }
  const [year, month, day] = dueDate.split('-').map(Number);
  const [hours, minutes] = dueTime.split(':').map(Number);
  if (![year, month, day, hours, minutes].every(Number.isFinite)) {
    throw new Error('Invalid dueDate or dueTime');
  }
  const parsedDueDate = new Date(year, month - 1, day, hours, minutes);
  if (Number.isNaN(parsedDueDate.getTime())) {
    throw new Error('Invalid dueDate or dueTime');
  }
  return {
    title,
    description,
    dueDate: parsedDueDate,
    dueTime,
    priority,
    tags,
    estimatedTime,
    category,
    user: userId
  };
}

function mapValue(value, key) {
  if (value instanceof Map) return value.get(key) ?? 0;
  return value?.[key] ?? 0;
}

function logWriteError(message, error) {
  if (error.code !== 'P2028') console.error(message, error);
}

function diagnosticError(error, clientVersion) {
  return {
    code: error.code ?? 'UNKNOWN',
    name: error.name ?? null,
    message: error.message ?? String(error),
    meta: error.meta ?? null,
    clientVersion: error.clientVersion ?? clientVersion ?? null
  };
}

function setSideEffectError(res, error) {
  if (error) {
    res.set(
      'X-Benchmark-Side-Effect-Error',
      Buffer.from(JSON.stringify(error)).toString('base64')
    );
  }
}

async function initializeMongoModel(model) {
  await model.createCollection();
  const indexes = new Map();
  for (const [keys, options] of model.schema.indexes()) {
    const key = JSON.stringify(keys);
    const existing = indexes.get(key);
    if (!existing || (options.unique && !existing.options.unique)) {
      indexes.set(key, { keys, options });
    }
  }
  for (const { keys, options } of indexes.values()) {
    await model.collection.createIndex(keys, options);
  }
}

async function setupFixtures({ database, prisma, operation, runId, count, workload }) {
  const userIds = createRequestUsers(runId, count, workload);
  const sourceTasks = [];
  for await (const batch of readTaskBatches(count)) sourceTasks.push(...batch);

  const prefix = `${FIXTURE_PREFIX}${runId}-`;
  if (database === 'mongo') {
    const [existingTasks, existingStats] = await Promise.all([
      Task.countDocuments({ user: { $regex: `^${prefix}` } }),
      UserStats.countDocuments({ user: { $regex: `^${prefix}` } })
    ]);
    if (existingTasks || existingStats) {
      throw new Error(`Refusing to overwrite existing MongoDB write fixtures for ${runId}`);
    }
  } else {
    const [existingUsers, existingTasks] = await Promise.all([
      prisma.user.count({ where: { id: { startsWith: prefix } } }),
      prisma.task.count({ where: { user: { startsWith: prefix } } })
    ]);
    if (existingUsers || existingTasks) {
      throw new Error(`Refusing to overwrite existing PostgreSQL write fixtures for ${runId}`);
    }
  }

  const now = new Date();
  const tasksByUser = new Map();
  const requestTasks = sourceTasks.map((task, index) => ({
    user: userIds[index],
    task
  }));
  for (const entry of requestTasks) {
    const tasks = tasksByUser.get(entry.user) ?? [];
    tasks.push(entry.task);
    tasksByUser.set(entry.user, tasks);
  }
  const users = [...tasksByUser].map(([id, tasks]) => ({ id, tasks }));
  const statsRows = users.map(({ id, tasks }) => ({
    user: id,
    totalTasksAssigned: operation === 'complete' ? tasks.length : 0,
    totalTasksCompleted: 0,
    totalTasksOverdue: 0,
    dailyStats: [],
    categoryCompletions: {},
    lastUpdated: now,
    createdAt: now,
    updatedAt: now
  }));
  const productivityRows = users.map(({ id, tasks }, index) => ({
    id: `bench-write-score-${runId}-${index}`,
    user: id,
    ...createWeekRange(now, 'mongo'),
    dailyScores: createDailyScores(tasks, operation),
    createdAt: now,
    updatedAt: now
  }));
  const streakRows = users.map(({ id }, index) => ({
    id: `bench-write-streak-${runId}-${index}`,
    user: id,
    currentStreak: 0,
    longestStreak: 0,
    lastCompletedDate: null,
    completedDates: [],
    createdAt: now,
    updatedAt: now
  }));
  const badgeRows = users.map(({ id }, index) => ({
    id: `bench-write-badge-${runId}-${index}`,
    user: id,
    ...createInitialBadge(),
    createdAt: now,
    updatedAt: now
  }));

  let taskIds = [];
  if (database === 'mongo') {
    await UserStats.insertMany(statsRows);
    await ProductivityScore.insertMany(productivityRows.map(({ id, ...row }) => row));
    await CompletionStreak.insertMany(streakRows.map(({ id, ...row }) => row));
    await Badge.insertMany(badgeRows.map(({ id, ...row }) => row));
    if (operation === 'complete') {
      const tasks = await Task.insertMany(
        requestTasks.map(({ user, task }) => createTaskPayload(task, user))
      );
      taskIds = tasks.map(task => String(task._id));
    }
  } else {
    const taskRows = requestTasks.map(({ user, task }, index) => ({
      id: `${runId}${index.toString(16).padStart(12, '0')}`,
      ...createTaskPayload(task, user)
    }));
    const operations = [
      prisma.user.createMany({
        data: users.map(({ id }) => ({ id, createdAt: now, updatedAt: now }))
      }),
      prisma.userStats.createMany({
        data: statsRows.map((row, index) => ({
          id: `bench-write-stats-${runId}-${index}`,
          user: row.user,
          totalTasksAssigned: row.totalTasksAssigned,
          totalTasksCompleted: row.totalTasksCompleted,
          totalTasksOverdue: row.totalTasksOverdue,
          dailyStats: row.dailyStats,
          categoryCompletions: row.categoryCompletions,
          lastUpdated: row.lastUpdated,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt
        }))
      }),
      prisma.productivityScore.createMany({
        data: productivityRows.map(row => ({
          id: row.id,
          user: row.user,
          weekStart: row.weekStart,
          weekEnd: row.weekEnd,
          dailyScores: row.dailyScores,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt
        }))
      }),
      prisma.completionStreak.createMany({
        data: streakRows.map(row => ({
          id: row.id,
          user: row.user,
          currentStreak: row.currentStreak,
          longestStreak: row.longestStreak,
          lastCompletedDate: row.lastCompletedDate,
          completedDates: row.completedDates,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt
        }))
      }),
      prisma.badge.createMany({
        data: badgeRows.map(row => ({
          id: row.id,
          user: row.user,
          taskCompletionBadge: row.taskCompletionBadge,
          streakBadge: row.streakBadge,
          totalTasksCompleted: row.totalTasksCompleted,
          currentStreak: row.currentStreak,
          badgesEarned: row.badgesEarned,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt
        }))
      })
    ];
    if (operation === 'complete') {
      operations.push(prisma.task.createMany({ data: taskRows }));
      taskIds = taskRows.map(task => task.id);
    }
    await prisma.$transaction(operations);
  }

  return { operation, runId, workload, users: userIds, taskIds };
}

async function cleanupFixtures(database, prisma, runId) {
  const prefix = `${FIXTURE_PREFIX}${runId}-`;
  if (database === 'mongo') {
    const userFilter = { user: { $regex: `^${prefix}` } };
    await CompletionTime.deleteMany(userFilter);
    await Task.deleteMany(userFilter);
    await Promise.all([
      Badge.deleteMany(userFilter),
      CompletionStreak.deleteMany(userFilter),
      ProductivityScore.deleteMany(userFilter),
      UserStats.deleteMany(userFilter)
    ]);
  } else {
    const userFilter = { startsWith: prefix };
    await prisma.completionTime.deleteMany({ where: { user: userFilter } });
    await prisma.task.deleteMany({ where: { user: userFilter } });
    await Promise.all([
      prisma.badge.deleteMany({ where: { user: userFilter } }),
      prisma.completionStreak.deleteMany({ where: { user: userFilter } }),
      prisma.productivityScore.deleteMany({ where: { user: userFilter } }),
      prisma.userStats.deleteMany({ where: { user: userFilter } })
    ]);
    await prisma.user.deleteMany({ where: { id: userFilter } });
  }
}

async function countFixtures(database, prisma, runId) {
  const prefix = `${FIXTURE_PREFIX}${runId}-`;
  if (database === 'mongo') {
    const userFilter = { user: { $regex: `^${prefix}` } };
    const [tasks, stats, productivity, streaks, completionTimes, badges] = await Promise.all([
      Task.countDocuments(userFilter),
      UserStats.countDocuments(userFilter),
      ProductivityScore.countDocuments(userFilter),
      CompletionStreak.countDocuments(userFilter),
      CompletionTime.countDocuments(userFilter),
      Badge.countDocuments(userFilter)
    ]);
    return { tasks, stats, productivity, streaks, completionTimes, badges };
  }
  const userFilter = { startsWith: prefix };
  const [tasks, stats, productivity, streaks, completionTimes, badges, users] = await Promise.all([
    prisma.task.count({ where: { user: userFilter } }),
    prisma.userStats.count({ where: { user: userFilter } }),
    prisma.productivityScore.count({ where: { user: userFilter } }),
    prisma.completionStreak.count({ where: { user: userFilter } }),
    prisma.completionTime.count({ where: { user: userFilter } }),
    prisma.badge.count({ where: { user: userFilter } }),
    prisma.user.count({ where: { id: userFilter } })
  ]);
  return { tasks, stats, productivity, streaks, completionTimes, badges, users };
}

function sameLocalDay(left, right) {
  const leftDate = new Date(left);
  const rightDate = new Date(right);
  leftDate.setHours(0, 0, 0, 0);
  rightDate.setHours(0, 0, 0, 0);
  return leftDate.getTime() === rightDate.getTime();
}

function mapKeys(value) {
  return value instanceof Map ? [...value.keys()] : Object.keys(value ?? {});
}

function mapsMatch(actual, expected) {
  const keys = new Set([...mapKeys(actual), ...Object.keys(expected)]);
  return [...keys].every(key => mapValue(actual, key) === (expected[key] ?? 0));
}

function expectedTaskBadge(completedCount) {
  const milestones = [
    { level: 1, milestone: 5, name: 'Task Initiate', emoji: '🐣' },
    { level: 2, milestone: 10, name: 'Getting Things Done', emoji: '📌' },
    { level: 3, milestone: 20, name: 'Workflow Warrior', emoji: '⚙️' },
    { level: 4, milestone: 50, name: 'Task Commander', emoji: '🚀' },
    { level: 5, milestone: 100, name: 'Task Master', emoji: '👑' },
    { level: 6, milestone: 250, name: 'Productivity Guru', emoji: '🧠' },
    { level: 7, milestone: 500, name: 'Legend of Discipline', emoji: '🏆' },
    { level: 8, milestone: 1000, name: 'Mythical Pull', emoji: '🌟' }
  ];
  const achieved = [...milestones].reverse().find(item => item.milestone <= completedCount);
  if (!achieved) {
    return {
      currentLevel: 0,
      currentProgress: completedCount,
      nextMilestone: 5,
      badgeName: 'Task Initiate',
      badgeEmoji: '🐣',
      earned: false
    };
  }
  const next = milestones.find(item => item.level === achieved.level + 1);
  return {
    currentLevel: achieved.level,
    currentProgress: next ? completedCount - achieved.milestone : 0,
    nextMilestone: next?.milestone ?? achieved.milestone,
    badgeName: achieved.name,
    badgeEmoji: achieved.emoji,
    earned: true
  };
}

async function verifyFixtures({ database, prisma, operation, runId, count, workload }) {
  const userIds = createRequestUsers(runId, count, workload);
  const uniqueUserIds = [...new Set(userIds)];
  let tasks;
  let stats;
  let scores;
  let streaks = [];
  let badges = [];
  let completionTimeRows = [];

  if (database === 'mongo') {
    const users = { $in: uniqueUserIds };
    [tasks, stats, scores, streaks, badges, completionTimeRows] = await Promise.all([
      Task.find({ user: users })
        .select('_id user title createdAt completed completedAt dueDate category')
        .lean(),
      UserStats.find({ user: users }).lean(),
      ProductivityScore.find({ user: users }).lean(),
      CompletionStreak.find({ user: users }).lean(),
      Badge.find({ user: users }).lean(),
      CompletionTime.find({ user: users })
        .select('user taskId taskTitle createdAt completedAt completionTimeHours')
        .lean()
    ]);
  } else {
    [tasks, stats, scores, streaks, badges, completionTimeRows] = await Promise.all([
      prisma.task.findMany({
        where: { user: { in: uniqueUserIds } },
        select: {
          id: true,
          user: true,
          title: true,
          createdAt: true,
          completed: true,
          completedAt: true,
          dueDate: true,
          category: true
        }
      }),
      prisma.userStats.findMany({ where: { user: { in: uniqueUserIds } } }),
      prisma.productivityScore.findMany({ where: { user: { in: uniqueUserIds } } }),
      prisma.completionStreak.findMany({ where: { user: { in: uniqueUserIds } } }),
      prisma.badge.findMany({ where: { user: { in: uniqueUserIds } } }),
      prisma.completionTime.findMany({
        where: { user: { in: uniqueUserIds } },
        select: {
          user: true,
          taskId: true,
          taskTitle: true,
          createdAt: true,
          completedAt: true,
          completionTimeHours: true
        }
      })
    ]);
  }

  const tasksByUser = new Map(uniqueUserIds.map(userId => [userId, []]));
  for (const task of tasks) tasksByUser.get(task.user)?.push(task);
  const completionTimes = completionTimeRows.length;
  const completionTimeByTask = new Map(
    completionTimeRows.map(row => [String(row.taskId).trim(), row])
  );
  const statsByUser = new Map(stats.map(row => [row.user, row]));
  const scoreByUser = new Map(scores.map(row => [row.user, row]));
  const streakByUser = new Map(streaks.map(row => [row.user, row]));
  const badgeByUser = new Map(badges.map(row => [row.user, row]));
  const isComplete = operation === 'complete';
  const expectedWeek = createWeekRange(new Date(), 'mongo');
  const verificationErrors = [];
  let valid = tasks.length === count &&
    stats.length === uniqueUserIds.length &&
    scores.length === uniqueUserIds.length &&
    streaks.length === uniqueUserIds.length &&
    badges.length === uniqueUserIds.length;

  for (const userId of uniqueUserIds) {
    const ownerTasks = tasksByUser.get(userId) ?? [];
    const stat = statsByUser.get(userId);
    const score = scoreByUser.get(userId);
    const streak = streakByUser.get(userId);
    const badge = badgeByUser.get(userId);
    if (!ownerTasks.length || !stat || !score || !streak || !badge) {
      valid = false;
      verificationErrors.push({
        userId,
        missing: {
          task: !ownerTasks.length,
          stats: !stat,
          productivity: !score,
          streak: !streak,
          badge: !badge
        }
      });
      continue;
    }
    const expectedCompleted = isComplete ? ownerTasks.length : 0;
    const expectedDailyAssigned = operation === 'create' ? ownerTasks.length : 0;
    const expectedDailyCompleted = isComplete ? ownerTasks.length : 0;
    const expectedCategoryAssignments = {};
    const expectedCategoryCompletions = {};
    const expectedWeekdayTotals = Object.fromEntries(WEEKDAYS.map(day => [day, 0]));
    const expectedWeekdayCompletions = Object.fromEntries(WEEKDAYS.map(day => [day, 0]));
    for (const task of ownerTasks) {
      const weekday = new Date(task.dueDate).toLocaleDateString('en-US', { weekday: 'long' });
      expectedWeekdayTotals[weekday] += 1;
      if (isComplete) expectedWeekdayCompletions[weekday] += 1;
      if (task.category && operation === 'create') {
        expectedCategoryAssignments[task.category] =
          (expectedCategoryAssignments[task.category] ?? 0) + 1;
      }
      if (task.category && isComplete) {
        expectedCategoryCompletions[task.category] =
          (expectedCategoryCompletions[task.category] ?? 0) + 1;
      }
    }

    const todaysDailyStats = (stat.dailyStats ?? [])
      .filter(entry => sameLocalDay(entry.date, new Date()));
    const actualDailyAssigned = todaysDailyStats.reduce(
      (total, entry) => total + (entry.tasksAssigned ?? 0),
      0
    );
    const actualDailyCompleted = todaysDailyStats.reduce(
      (total, entry) => total + (entry.tasksCompleted ?? 0),
      0
    );
    const actualDailyCategories = {};
    for (const entry of todaysDailyStats) {
      for (const category of mapKeys(entry.categoryStats)) {
        actualDailyCategories[category] =
          (actualDailyCategories[category] ?? 0) + mapValue(entry.categoryStats, category);
      }
    }
    const expectedBadge = expectedTaskBadge(expectedCompleted);
    const expectedEarnedLevels = Array.from({ length: expectedBadge.currentLevel }, (_value, index) => index + 1);
    const actualEarnedLevels = (badge.badgesEarned ?? [])
      .filter(item => item.type === 'task')
      .map(item => item.level)
      .sort((left, right) => left - right);
    const actualProductivityDays = WEEKDAYS.map(day => ({
      total: mapValue(score.dailyScores, day)?.total ?? 0,
      completed: mapValue(score.dailyScores, day)?.completed ?? 0
    }));
    const expectedProductivityDays = WEEKDAYS.map(day => ({
      total: expectedWeekdayTotals[day],
      completed: expectedWeekdayCompletions[day]
    }));
    const ownerCompletionTimes = completionTimeRows.filter(row => row.user === userId);
    const expectedCompletionTasks = ownerTasks.filter(task =>
      isComplete && task.completedAt && new Date(task.completedAt) > new Date(task.createdAt)
    );
    const completionTimeValuesValid = expectedCompletionTasks.every(task => {
      const taskId = String(task._id ?? task.id).trim();
      const row = completionTimeByTask.get(taskId);
      const expectedHours = (new Date(task.completedAt) - new Date(task.createdAt)) / 3600000;
      return row &&
        row.user === userId &&
        row.taskTitle === task.title &&
        new Date(row.createdAt).getTime() === new Date(task.createdAt).getTime() &&
        new Date(row.completedAt).getTime() === new Date(task.completedAt).getTime() &&
        Math.abs(row.completionTimeHours - expectedHours) < 0.000001;
    });
    const checks = {
      taskCount: ownerTasks.length === userIds.filter(id => id === userId).length,
      taskState: ownerTasks.every(task => task.completed === isComplete),
      completedAt: !isComplete || ownerTasks.every(task => task.completedAt != null),
      totalTasksAssigned: stat.totalTasksAssigned === ownerTasks.length,
      totalTasksCompleted: stat.totalTasksCompleted === expectedCompleted,
      categoryCompletion: mapsMatch(stat.categoryCompletions, expectedCategoryCompletions),
      dailyStats: todaysDailyStats.length === 1 &&
        actualDailyAssigned === expectedDailyAssigned &&
        actualDailyCompleted === expectedDailyCompleted &&
        mapsMatch(actualDailyCategories, expectedCategoryAssignments),
      productivityWeek: new Date(score.weekStart).getTime() === expectedWeek.weekStart.getTime() &&
        new Date(score.weekEnd).getTime() === expectedWeek.weekEnd.getTime(),
      productivityTotals: JSON.stringify(actualProductivityDays) === JSON.stringify(expectedProductivityDays),
      currentStreak: streak.currentStreak === (isComplete ? 1 : 0),
      longestStreak: streak.longestStreak === (isComplete ? 1 : 0),
      streakDates: streak.completedDates.length === (isComplete ? 1 : 0) &&
        (!isComplete || sameLocalDay(streak.completedDates[0], new Date())),
      badgeTotalCompleted: badge.totalTasksCompleted === expectedCompleted,
      badgeCurrentStreak: badge.currentStreak === (isComplete ? 1 : 0),
      taskBadge: Object.keys(expectedBadge).every(key =>
        badge.taskCompletionBadge?.[key] === expectedBadge[key]
      ),
      taskBadgeEarnedLevels: JSON.stringify(actualEarnedLevels) === JSON.stringify(expectedEarnedLevels),
      streakBadgeProgress: badge.streakBadge.currentProgress === (isComplete ? 1 : 0),
      completionTimes: ownerCompletionTimes.length === expectedCompletionTasks.length &&
        completionTimeValuesValid
    };
    if (Object.values(checks).some(check => !check)) {
      valid = false;
      verificationErrors.push({
        userId,
        checks,
        expectedTaskCount: userIds.filter(id => id === userId).length,
        actualTaskCount: ownerTasks.length,
        dailyStats: checks.dailyStats ? undefined : todaysDailyStats.map(entry => ({
          tasksAssigned: entry.tasksAssigned,
          tasksCompleted: entry.tasksCompleted,
          categoryStats: Object.fromEntries(mapKeys(entry.categoryStats)
            .map(category => [category, mapValue(entry.categoryStats, category)]))
        })),
        productivity: checks.productivityTotals ? undefined : {
          actual: actualProductivityDays,
          expected: expectedProductivityDays
        },
        actualSideEffects: {
          totalTasksAssigned: stat.totalTasksAssigned,
          totalTasksCompleted: stat.totalTasksCompleted,
          categoryCompletions: Object.fromEntries(mapKeys(stat.categoryCompletions)
            .map(category => [category, mapValue(stat.categoryCompletions, category)])),
          productivityWeekStart: score.weekStart,
          productivityWeekEnd: score.weekEnd,
          currentStreak: streak.currentStreak,
          longestStreak: streak.longestStreak,
          taskBadge: badge.taskCompletionBadge,
          streakBadge: badge.streakBadge,
          completionTimeRows: ownerCompletionTimes.length
        }
      });
    }
  }
  const expectedCompletionTimeCount = tasks.filter(task =>
    isComplete && task.completedAt && new Date(task.completedAt) > new Date(task.createdAt)
  ).length;
  const completionTimeCountValid = completionTimes === expectedCompletionTimeCount &&
    completionTimeRows.every(row => row.completionTimeHours > 0);
  valid = valid && completionTimeCountValid;
  if (!completionTimeCountValid) {
    verificationErrors.push({
      completionTimeCountValid,
      expectedCompletionTimeCount,
      actualCompletionTimeCount: completionTimes
    });
  }

  return {
    valid,
    taskRows: tasks.length,
    statsRows: stats.length,
    productivityRows: scores.length,
    streakRows: streaks.length,
    badgeRows: badges.length,
    completionTimeRows: completionTimes,
    users: uniqueUserIds.length,
    verificationErrors: verificationErrors.slice(0, 10)
  };
}

async function main() {
  const database = argument('database');
  const port = Number(argument('port'));
  // Keep the legacy helpers' per-write console output out of the measured workflow.
  console.log = () => {};
  if (!['mongo', 'postgres'].includes(database)) {
    throw new Error('--database must be mongo or postgres');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('--port must be a valid TCP port');
  }

  let prisma;
  let supportSchemaOwned = false;
  const mongoCollectionsToDrop = new Set();
  let server;
  let closed = false;
  let baselineTaskRows;
  let postgresPoolConfiguration;
  try {
    if (database === 'mongo') {
      await mongoose.connect(withMongoPoolSize(getMongoBenchmarkUri()));
      baselineTaskRows = await Task.countDocuments();
      if (baselineTaskRows !== getBenchmarkSettings().rowCount) {
        throw new Error(`Expected ${getBenchmarkSettings().rowCount} canonical tasks; found ${baselineTaskRows}`);
      }
      const existing = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
      const collectionNames = new Set(existing.map(collection => collection.name));
      const occupied = [];
      const modelsToInitialize = [];
      for (const model of MODELS) {
        if (!collectionNames.has(model.collection.name)) {
          mongoCollectionsToDrop.add(model.collection.name);
          modelsToInitialize.push(model);
          continue;
        }
        const rowCount = await model.countDocuments();
        if (rowCount !== 0) occupied.push(`${model.collection.name} (${rowCount} rows)`);
      }
      if (occupied.length) {
        throw new Error(`Refusing to use non-empty MongoDB write collections: ${occupied.join(', ')}`);
      }
      supportSchemaOwned = true;
      await Promise.all(modelsToInitialize.map(initializeMongoModel));
    } else {
      const postgresUrl = withPostgresPoolSize(getPostgresBenchmarkUrl());
      const parsedPostgresUrl = new URL(postgresUrl);
      postgresPoolConfiguration = {
        host: parsedPostgresUrl.hostname,
        port: Number(parsedPostgresUrl.port),
        database: decodeURIComponent(parsedPostgresUrl.pathname.replace(/^\/+/, '').split('/')[0]),
        connectionLimit: Number(parsedPostgresUrl.searchParams.get('connection_limit')),
        poolTimeout: parsedPostgresUrl.searchParams.get('pool_timeout'),
        transactionMaxWaitMilliseconds: 2000,
        transactionTimeoutMilliseconds: 5000,
        transactionOptionsExplicitlyConfigured: false
      };
      prisma = new PrismaClient({
        datasources: { db: { url: postgresUrl } }
      });
      await prisma.$connect();
      baselineTaskRows = await prisma.task.count();
      if (baselineTaskRows !== getBenchmarkSettings().rowCount) {
        throw new Error(`Expected ${getBenchmarkSettings().rowCount} canonical tasks; found ${baselineTaskRows}`);
      }
      await createWriteSupportSchema(prisma);
      supportSchemaOwned = true;
    }

    const app = express();
    app.disable('etag');
    app.use(express.json({ limit: '32kb' }));
    app.get('/__benchmark/health', async (_req, res) => {
      try {
        const currentTaskRows = database === 'mongo'
          ? await Task.countDocuments()
          : await prisma.task.count();
        res.json({ database, baselineTaskRows, currentTaskRows });
      } catch (error) {
        console.error(`Benchmark ${database} health check failed:`, error);
        res.status(500).json({ message: 'Benchmark health check failed' });
      }
    });

    app.get('/__benchmark/diagnostics', async (_req, res) => {
      if (database !== 'postgres') {
        return res.json({ database, poolConfiguration: null });
      }
      try {
        const [settings, activity] = await Promise.all([
          prisma.$queryRaw`
            SELECT
              current_setting('max_connections')::int AS max_connections,
              current_setting('superuser_reserved_connections')::int AS reserved_connections,
              current_database() AS database_name,
              inet_server_port() AS server_port
          `,
          prisma.$queryRaw`
            SELECT
              count(*)::int AS visible_connections,
              count(*) FILTER (WHERE datname = current_database())::int AS current_database_connections,
              count(*) FILTER (WHERE state = 'active' AND datname = current_database())::int AS active_connections,
              count(*) FILTER (WHERE wait_event_type = 'Lock' AND datname = current_database())::int AS lock_waits
            FROM pg_stat_activity
          `
        ]);
        const capacity = settings[0];
        const currentActivity = activity[0];
        return res.json({
          database,
          clientVersion: prisma._clientVersion,
          poolConfiguration: postgresPoolConfiguration,
          server: capacity,
          activity: {
            ...currentActivity,
            estimatedAvailableConnections: capacity.max_connections -
              currentActivity.visible_connections -
              capacity.reserved_connections
          }
        });
      } catch (error) {
        console.error('Benchmark PostgreSQL diagnostics failed:', error);
        return res.status(500).json({ message: 'Benchmark PostgreSQL diagnostics failed' });
      }
    });

    app.post('/__benchmark/fixtures', async (req, res) => {
      try {
        const { operation, runId, count, workload } = req.body;
        if (!['create', 'complete'].includes(operation) ||
            !WORKLOADS.includes(workload) ||
            !validRunId(runId) ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            count > 1000) {
          return res.status(400).json({ message: 'Invalid benchmark fixture request' });
        }
        res.json(await setupFixtures({ database, prisma, operation, runId, count, workload }));
      } catch (error) {
        console.error(`Benchmark ${database} fixture setup failed:`, error);
        res.status(500).json({ message: 'Benchmark fixture setup failed' });
      }
    });

    app.get('/__benchmark/verify/:operation/:workload/:runId/:count', async (req, res) => {
      try {
        const { operation, workload, runId, count: countText } = req.params;
        const count = Number(countText);
        if (!['create', 'complete'].includes(operation) ||
            !WORKLOADS.includes(workload) ||
            !validRunId(runId) ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            count > 1000) {
          return res.status(400).json({ message: 'Invalid benchmark verification request' });
        }
        res.json(await verifyFixtures({ database, prisma, operation, runId, count, workload }));
      } catch (error) {
        console.error(`Benchmark ${database} fixture verification failed:`, error);
        res.status(500).json({ message: 'Benchmark fixture verification failed' });
      }
    });

    app.delete('/__benchmark/fixtures/:runId', async (req, res) => {
      try {
        if (!validRunId(req.params.runId)) {
          return res.status(400).json({ message: 'Invalid benchmark fixture id' });
        }
        await cleanupFixtures(database, prisma, req.params.runId);
        const remaining = await countFixtures(database, prisma, req.params.runId);
        const cleaned = Object.values(remaining).every(value => value === 0);
        res.json({ cleaned, remaining });
      } catch (error) {
        console.error(`Benchmark ${database} fixture cleanup failed:`, error);
        res.status(500).json({ message: 'Benchmark fixture cleanup failed' });
      }
    });

    app.post('/api/tasks', async (req, res) => {
      const userId = req.get('x-benchmark-user');
      if (!validUserId(userId)) {
        return res.status(400).json({ message: 'Invalid benchmark user' });
      }
      let data;
      try {
        data = parseCreateBody(req.body, userId);
      } catch (error) {
        return res.status(400).json({ message: error.message });
      }

      const startedAt = performance.now();
      try {
        let task;
        let sideEffectError;
        if (database === 'mongo') {
          task = new Task(data);
          await task.save();
          sideEffectError = await updateBenchmarkMongoStats(userId, task, 'create');
          await updateMongoProductivityOnTaskCreate(userId, taskInCurrentWeek(task));
        } else {
          task = await prisma.$transaction(async transaction => {
            const created = await transaction.task.create({
              data: { ...data, id: randomBytes(12).toString('hex') }
            });
            await updateStatsOnTaskCreate(userId, created, transaction);
            await updateProductivityOnTaskCreate(userId, taskInCurrentWeek(created), transaction);
            return created;
          });
        }
        res.set('X-Benchmark-DB-Workflow-Ms', (performance.now() - startedAt).toFixed(3));
        res.set('Cache-Control', 'no-store');
        setSideEffectError(res, sideEffectError);
        res.status(201).json(database === 'mongo' ? task : serializeTask(task));
      } catch (error) {
        logWriteError(`Benchmark ${database} task creation failed:`, error);
        res.set('X-Benchmark-Error-Code', error.code ?? 'UNKNOWN');
        res.status(500).json({
          message: 'Benchmark task creation failed',
          error: diagnosticError(error, prisma?._clientVersion)
        });
      }
    });

    app.patch('/api/tasks/:id/toggle', async (req, res) => {
      const userId = req.get('x-benchmark-user');
      if (!validUserId(userId)) {
        return res.status(400).json({ message: 'Invalid benchmark user' });
      }
      const startedAt = performance.now();
      try {
        if (database === 'mongo') {
          const task = await Task.findOne({ _id: req.params.id, user: userId });
          if (!task) return res.status(404).json({ message: 'Task not found' });
          const completed = !task.completed;
          task.completed = completed;
          task.completedAt = completed ? new Date() : null;
          if (completed) task.overdueNotificationSent = false;
          await task.save();
          const sideEffectError = await updateBenchmarkMongoStats(userId, task, 'complete');
          await updateMongoProductivityOnTaskComplete(
            userId,
            taskInCurrentWeek(task),
            completed
          );
          const streakBadgeResult = await updateMongoCompletionStreak(userId, task, completed);
          const { newlyEarnedBadge } = await updateMongoBadgeOnTaskComplete(userId, completed);
          if (completed) await storeMongoCompletionTime(userId, task);
          res.set('X-Benchmark-DB-Workflow-Ms', (performance.now() - startedAt).toFixed(3));
          res.set('Cache-Control', 'no-store');
          setSideEffectError(res, sideEffectError);
          const response = { task };
          if (newlyEarnedBadge) response.newlyEarnedBadge = newlyEarnedBadge;
          else if (streakBadgeResult) response.newlyEarnedBadge = streakBadgeResult;
          return res.json(response);
        }

        const task = await prisma.task.findFirst({ where: { id: req.params.id, user: userId } });
        if (!task) return res.status(404).json({ message: 'Task not found' });
        const completed = !task.completed;
        const completedAt = completed ? new Date() : null;
        const overdueNotificationSent = completed ? false : task.overdueNotificationSent;
        const result = await prisma.$transaction(async transaction => {
          const stateChange = await transaction.task.updateMany({
            where: { id: task.id, user: userId, completed: task.completed },
            data: { completed, completedAt, overdueNotificationSent }
          });
          if (!stateChange.count) {
            const conflict = new Error('Task completion state changed concurrently');
            conflict.code = 'TASK_STATE_CONFLICT';
            throw conflict;
          }
          const savedTask = await transaction.task.findUnique({ where: { id: task.id } });
          await updateStatsOnTaskComplete(userId, savedTask, completed, transaction);
          await updateProductivityOnTaskComplete(
            userId,
            taskInCurrentWeek(savedTask),
            completed,
            transaction
          );
          const streakBadgeResult = await updateCompletionStreak(userId, savedTask, completed, transaction);
          const { newlyEarnedBadge } = await updateBadgeOnTaskComplete(userId, completed, transaction);
          if (completed) await storeCompletionTime(userId, savedTask, transaction);
          return { task: savedTask, streakBadgeResult, newlyEarnedBadge };
        });
        res.set('X-Benchmark-DB-Workflow-Ms', (performance.now() - startedAt).toFixed(3));
        res.set('Cache-Control', 'no-store');
        const response = { task: serializeTask(result.task) };
        if (result.newlyEarnedBadge) response.newlyEarnedBadge = result.newlyEarnedBadge;
        else if (result.streakBadgeResult) response.newlyEarnedBadge = result.streakBadgeResult;
        return res.json(response);
      } catch (error) {
        logWriteError(`Benchmark ${database} task completion failed:`, error);
        res.set('X-Benchmark-Error-Code', error.code ?? 'UNKNOWN');
        res.status(error.code === 'TASK_STATE_CONFLICT' ? 409 : 500)
          .json({
            message: 'Benchmark task completion failed',
            error: diagnosticError(error, prisma?._clientVersion)
          });
      }
    });

    server = await new Promise((resolve, reject) => {
      const listener = app.listen(port, '127.0.0.1', () => resolve(listener));
      listener.once('error', reject);
    });
    console.log(`Ready: ${database} write API on 127.0.0.1:${port}`);

    const input = createInterface({ input: stdin });
    input.on('line', async line => {
      if (line.trim() !== 'stop') return;
      input.close();
      try {
        await close();
        process.exit(0);
      } catch (error) {
        console.error('Benchmark write server shutdown failed:', error);
        process.exit(1);
      }
    });
  } catch (error) {
    if (supportSchemaOwned) {
      try {
        await close();
      } catch (cleanupError) {
        console.error('Benchmark write server cleanup failed:', cleanupError);
      }
    } else {
      await disconnect();
    }
    throw error;
  }

  async function close() {
    if (closed) return;
    closed = true;
    try {
      if (server) {
        await new Promise((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
        });
      }
      await cleanupAllFixtures();
      if (database === 'mongo' && supportSchemaOwned) {
        await dropMongoSupportCollections(mongoCollectionsToDrop);
      }
      if (database === 'postgres' && supportSchemaOwned) await dropWriteSupportSchema(prisma);
    } finally {
      await disconnect();
    }
  }

  async function cleanupAllFixtures() {
    const allPrefix = `${FIXTURE_PREFIX}`;
    if (database === 'mongo') {
      const userFilter = { user: { $regex: `^${allPrefix}` } };
      await CompletionTime.deleteMany(userFilter);
      await Task.deleteMany(userFilter);
      await Promise.all([
        Badge.deleteMany(userFilter),
        CompletionStreak.deleteMany(userFilter),
        ProductivityScore.deleteMany(userFilter),
        UserStats.deleteMany(userFilter)
      ]);
    } else {
      const userFilter = { startsWith: allPrefix };
      await prisma.completionTime.deleteMany({ where: { user: userFilter } });
      await prisma.task.deleteMany({ where: { user: userFilter } });
      await Promise.all([
        prisma.badge.deleteMany({ where: { user: userFilter } }),
        prisma.completionStreak.deleteMany({ where: { user: userFilter } }),
        prisma.productivityScore.deleteMany({ where: { user: userFilter } }),
        prisma.userStats.deleteMany({ where: { user: userFilter } })
      ]);
      await prisma.user.deleteMany({ where: { id: userFilter } });
    }
  }

  async function dropMongoSupportCollections(collectionsToDrop) {
    const existing = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
    const collectionNames = new Set(existing.map(collection => collection.name));
    for (const model of MODELS) {
      if (collectionsToDrop.has(model.collection.name) &&
          collectionNames.has(model.collection.name)) {
        await model.collection.drop();
      }
    }
  }

  async function disconnect() {
    if (prisma) await prisma.$disconnect();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
