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
  updateStatsOnTaskCreate as updateMongoStatsOnTaskCreate,
  updateStatsOnTaskComplete as updateMongoStatsOnTaskComplete
} from '../utils/statsManager.js';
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

function createDailyScores(task, operation) {
  const taskDay = new Date(task.dueDate).toLocaleDateString('en-US', { weekday: 'long' });
  return Object.fromEntries(WEEKDAYS.map(day => [
    day,
    {
      completed: 0,
      total: operation === 'complete' && day === taskDay ? 1 : 0
    }
  ]));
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

async function setupFixtures({ database, prisma, operation, runId, count }) {
  const userIds = createUserIds(runId, count);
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
  const users = userIds.map((id, index) => ({ id, task: sourceTasks[index] }));
  const statsRows = users.map(({ id }) => ({
    user: id,
    totalTasksAssigned: operation === 'complete' ? 1 : 0,
    totalTasksCompleted: 0,
    totalTasksOverdue: 0,
    dailyStats: [],
    categoryCompletions: {},
    lastUpdated: now,
    createdAt: now,
    updatedAt: now
  }));
  const productivityRows = users.map(({ id, task }, index) => ({
    id: `bench-write-score-${runId}-${index}`,
    user: id,
    ...createWeekRange(database === 'mongo' ? now : task.dueDate, database),
    dailyScores: createDailyScores(task, operation),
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
      const tasks = await Task.insertMany(users.map(({ id, task }) => createTaskPayload(task, id)));
      taskIds = tasks.map(task => String(task._id));
    }
  } else {
    const taskRows = users.map(({ id, task }, index) => ({
      id: `${runId}${index.toString(16).padStart(12, '0')}`,
      ...createTaskPayload(task, id)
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

  return { operation, runId, users: userIds, taskIds };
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

async function verifyFixtures({ database, prisma, operation, runId, count }) {
  const userIds = createUserIds(runId, count);
  let tasks;
  let stats;
  let scores;
  let streaks = [];
  let badges = [];
  let completionTimeRows = [];

  if (database === 'mongo') {
    const users = { $in: userIds };
    [tasks, stats, scores, streaks, badges, completionTimeRows] = await Promise.all([
      Task.find({ user: users }).select('user completed completedAt dueDate category').lean(),
      UserStats.find({ user: users }).lean(),
      ProductivityScore.find({ user: users }).lean(),
      CompletionStreak.find({ user: users }).lean(),
      Badge.find({ user: users }).lean(),
      CompletionTime.find({ user: users }).select('completionTimeHours').lean()
    ]);
  } else {
    [tasks, stats, scores, streaks, badges, completionTimeRows] = await Promise.all([
      prisma.task.findMany({
        where: { user: { in: userIds } },
        select: { user: true, completed: true, completedAt: true, dueDate: true, category: true }
      }),
      prisma.userStats.findMany({ where: { user: { in: userIds } } }),
      prisma.productivityScore.findMany({ where: { user: { in: userIds } } }),
      prisma.completionStreak.findMany({ where: { user: { in: userIds } } }),
      prisma.badge.findMany({ where: { user: { in: userIds } } }),
      prisma.completionTime.findMany({
        where: { user: { in: userIds } },
        select: { completionTimeHours: true }
      })
    ]);
  }

  const completionTimes = completionTimeRows.length;
  const taskByUser = new Map(tasks.map(task => [task.user, task]));
  const statsByUser = new Map(stats.map(row => [row.user, row]));
  const scoreByUser = new Map(scores.map(row => [row.user, row]));
  const streakByUser = new Map(streaks.map(row => [row.user, row]));
  const badgeByUser = new Map(badges.map(row => [row.user, row]));
  const isComplete = operation === 'complete';
  const expectedAssigned = 1;
  const expectedCompleted = isComplete ? 1 : 0;
  const verificationErrors = [];
  let valid = tasks.length === count &&
    stats.length === count &&
    scores.length === count &&
    completionTimes === (isComplete ? count : 0);

  for (const userId of userIds) {
    const task = taskByUser.get(userId);
    const stat = statsByUser.get(userId);
    const score = scoreByUser.get(userId);
    const streak = streakByUser.get(userId);
    const badge = badgeByUser.get(userId);
    if (!task || !stat || !score || !streak || !badge) {
      valid = false;
      verificationErrors.push({
        userId,
        missing: {
          task: !task,
          stats: !stat,
          productivity: !score,
          streak: !streak,
          badge: !badge
        }
      });
      continue;
    }
    const weekday = new Date(task.dueDate).toLocaleDateString('en-US', { weekday: 'long' });
    const dayScore = score.dailyScores?.[weekday];
    const checks = {
      taskState: task.completed === isComplete,
      completedAt: !isComplete || task.completedAt != null,
      totalTasksAssigned: stat.totalTasksAssigned === expectedAssigned,
      totalTasksCompleted: stat.totalTasksCompleted === expectedCompleted,
      categoryCompletion: mapValue(stat.categoryCompletions, task.category) === expectedCompleted,
      dailyStats: (stat.dailyStats ?? []).some(entry =>
        entry.tasksAssigned === (operation === 'create' ? 1 : 0) &&
        entry.tasksCompleted === expectedCompleted &&
        mapValue(entry.categoryStats, task.category) === (operation === 'create' ? 1 : 0)
      ),
      productivityTotal: dayScore?.total === 1,
      productivityCompleted: dayScore?.completed === expectedCompleted,
      currentStreak: streak.currentStreak === expectedCompleted,
      longestStreak: streak.longestStreak === expectedCompleted,
      streakDates: streak.completedDates.length === expectedCompleted,
      badgeTotalCompleted: badge.totalTasksCompleted === expectedCompleted,
      badgeCurrentStreak: badge.currentStreak === expectedCompleted,
      taskBadgeProgress: badge.taskCompletionBadge.currentProgress === expectedCompleted,
      streakBadgeProgress: badge.streakBadge.currentProgress === expectedCompleted
    };
    if (Object.values(checks).some(check => !check)) {
      valid = false;
      verificationErrors.push({
        userId,
        checks,
        dailyStats: checks.dailyStats ? undefined : (stat.dailyStats ?? []).map(entry => ({
          tasksAssigned: entry.tasksAssigned,
          tasksCompleted: entry.tasksCompleted,
          categoryValue: mapValue(entry.categoryStats, task.category),
          categoryKeys: entry.categoryStats instanceof Map
            ? [...entry.categoryStats.keys()]
            : Object.keys(entry.categoryStats ?? {})
        }))
      });
    }
  }
  const completionDurationsValid = completionTimeRows.every(row => row.completionTimeHours > 0);
  valid = valid && completionDurationsValid;
  if (!completionDurationsValid) verificationErrors.push({ completionDurationsValid: false });

  return {
    valid,
    taskRows: tasks.length,
    statsRows: stats.length,
    productivityRows: scores.length,
    streakRows: streaks.length,
    badgeRows: badges.length,
    completionTimeRows: completionTimes,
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
      prisma = new PrismaClient({
        datasources: { db: { url: withPostgresPoolSize(getPostgresBenchmarkUrl()) } }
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

    app.post('/__benchmark/fixtures', async (req, res) => {
      try {
        const { operation, runId, count } = req.body;
        if (!['create', 'complete'].includes(operation) ||
            !validRunId(runId) ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            count > 1000) {
          return res.status(400).json({ message: 'Invalid benchmark fixture request' });
        }
        res.json(await setupFixtures({ database, prisma, operation, runId, count }));
      } catch (error) {
        console.error(`Benchmark ${database} fixture setup failed:`, error);
        res.status(500).json({ message: 'Benchmark fixture setup failed' });
      }
    });

    app.get('/__benchmark/verify/:operation/:runId/:count', async (req, res) => {
      try {
        const { operation, runId, count: countText } = req.params;
        const count = Number(countText);
        if (!['create', 'complete'].includes(operation) ||
            !validRunId(runId) ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            count > 1000) {
          return res.status(400).json({ message: 'Invalid benchmark verification request' });
        }
        res.json(await verifyFixtures({ database, prisma, operation, runId, count }));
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
        const task = database === 'mongo'
          ? await (async () => {
            const created = new Task(data);
            await created.save();
            await updateMongoStatsOnTaskCreate(userId, created);
            await updateMongoProductivityOnTaskCreate(userId, created);
            return created;
          })()
          : await prisma.$transaction(async transaction => {
            const created = await transaction.task.create({
              data: { ...data, id: randomBytes(12).toString('hex') }
            });
            await updateStatsOnTaskCreate(userId, created, transaction);
            await updateProductivityOnTaskCreate(userId, created, transaction);
            return created;
          });
        res.set('X-Benchmark-DB-Workflow-Ms', (performance.now() - startedAt).toFixed(3));
        res.set('Cache-Control', 'no-store');
        res.status(201).json(database === 'mongo' ? task : serializeTask(task));
      } catch (error) {
        logWriteError(`Benchmark ${database} task creation failed:`, error);
        res.set('X-Benchmark-Error-Code', error.code ?? 'UNKNOWN');
        res.status(500).json({ message: 'Benchmark task creation failed' });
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
          await updateMongoStatsOnTaskComplete(userId, task, completed);
          await updateMongoProductivityOnTaskComplete(userId, task, completed);
          const streakBadgeResult = await updateMongoCompletionStreak(userId, task, completed);
          const { newlyEarnedBadge } = await updateMongoBadgeOnTaskComplete(userId, completed);
          if (completed) await storeMongoCompletionTime(userId, task);
          res.set('X-Benchmark-DB-Workflow-Ms', (performance.now() - startedAt).toFixed(3));
          res.set('Cache-Control', 'no-store');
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
          await updateProductivityOnTaskComplete(userId, savedTask, completed, transaction);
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
          .json({ message: 'Benchmark task completion failed' });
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
