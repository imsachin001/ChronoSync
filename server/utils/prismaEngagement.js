import { prisma } from '../config/prisma.js';

const TASK_MILESTONES = [
  { level: 1, milestone: 5, name: 'Task Initiate', emoji: '🐣' },
  { level: 2, milestone: 10, name: 'Getting Things Done', emoji: '📌' },
  { level: 3, milestone: 20, name: 'Workflow Warrior', emoji: '⚙️' },
  { level: 4, milestone: 50, name: 'Task Commander', emoji: '🚀' },
  { level: 5, milestone: 100, name: 'Task Master', emoji: '👑' },
  { level: 6, milestone: 250, name: 'Productivity Guru', emoji: '🧠' },
  { level: 7, milestone: 500, name: 'Legend of Discipline', emoji: '🏆' },
  { level: 8, milestone: 1000, name: 'Mythical Pull', emoji: '🌟' }
];
const STREAK_MILESTONES = [
  { level: 1, milestone: 7, name: 'Focus Streak', emoji: '🔥' },
  { level: 2, milestone: 30, name: 'Momentum Builder', emoji: '⚡' },
  { level: 3, milestone: 100, name: 'Discipline Monk', emoji: '🧠' },
  { level: 4, milestone: 200, name: 'Zen Master', emoji: '🐉' },
  { level: 5, milestone: 365, name: 'One-Year Warrior', emoji: '🌍' },
  { level: 6, milestone: 1000, name: 'Final Boss', emoji: '🏆' }
];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const startOfDay = date => {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
};

function streakLength(dates) {
  const uniqueDates = [...new Set(dates.map(date => startOfDay(date).getTime()))].sort((a, b) => b - a);
  if (!uniqueDates.length) return 0;
  const today = startOfDay(new Date()).getTime();
  let check = today;
  let count = 0;
  for (const date of uniqueDates) {
    const difference = Math.round((check - date) / 86400000);
    if (difference > 1) break;
    count++;
    check = date;
  }
  return count;
}

function initialTaskBadge() {
  return { currentLevel: 0, currentProgress: 0, nextMilestone: 5, badgeName: 'Task Initiate', badgeEmoji: '🐣', earned: false };
}
function initialStreakBadge() {
  return { currentLevel: 0, currentProgress: 0, nextMilestone: 7, badgeName: 'Focus Streak', badgeEmoji: '🔥', earned: false };
}

async function getStats(db, userId) {
  return db.userStats.upsert({
    where: { user: userId },
    create: { user: userId },
    update: {}
  });
}

async function getScore(db, userId, dueDate = new Date()) {
  const date = new Date(dueDate);
  const mondayOffset = (date.getDay() + 6) % 7;
  const weekStart = startOfDay(new Date(date.getTime() - mondayOffset * 86400000));
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  weekEnd.setHours(23, 59, 59, 999);
  const dailyScores = Object.fromEntries(WEEKDAYS.map(day => [day, { completed: 0, total: 0 }]));
  return db.productivityScore.upsert({
    where: { user_weekStart: { user: userId, weekStart } },
    create: { user: userId, weekStart, weekEnd, dailyScores },
    update: {}
  });
}

function adjustDayStat(scores, day, field, delta) {
  const next = structuredClone(scores ?? {});
  const value = next[day] ?? { completed: 0, total: 0 };
  value[field] = field === 'completed' ? Math.max(0, value[field] + delta) : value[field] + delta;
  next[day] = value;
  return next;
}

export async function updateStatsOnTaskCreate(userId, task, db = prisma) {
  const stats = await getStats(db, userId);
  const today = startOfDay(new Date()).toISOString();
  const dailyStats = Array.isArray(stats.dailyStats) ? structuredClone(stats.dailyStats) : [];
  let daily = dailyStats.find(entry => startOfDay(entry.date).getTime() === startOfDay(today).getTime());
  if (!daily) {
    daily = { date: today, tasksAssigned: 0, tasksCompleted: 0, tasksOverdue: 0, categoryStats: {} };
    dailyStats.push(daily);
  }
  daily.tasksAssigned = (daily.tasksAssigned ?? 0) + 1;
  if (task.category) {
    daily.categoryStats ??= {};
    daily.categoryStats[task.category] = (daily.categoryStats[task.category] ?? 0) + 1;
  }
  await db.userStats.update({
    where: { user: userId },
    data: { totalTasksAssigned: { increment: 1 }, dailyStats, lastUpdated: new Date() }
  });
}

export async function updateStatsOnTaskComplete(userId, task, completed, db = prisma) {
  const stats = await getStats(db, userId);
  const today = startOfDay(new Date()).toISOString();
  const dailyStats = Array.isArray(stats.dailyStats) ? structuredClone(stats.dailyStats) : [];
  let daily = dailyStats.find(entry => startOfDay(entry.date).getTime() === startOfDay(today).getTime());
  if (!daily && completed) {
    daily = { date: today, tasksAssigned: 0, tasksCompleted: 0, tasksOverdue: 0, categoryStats: {} };
    dailyStats.push(daily);
  }
  if (daily) daily.tasksCompleted = Math.max(0, (daily.tasksCompleted ?? 0) + (completed ? 1 : -1));
  const categories = { ...(stats.categoryCompletions ?? {}) };
  if (task.category) categories[task.category] = Math.max(0, (categories[task.category] ?? 0) + (completed ? 1 : -1));
  await db.userStats.update({
    where: { user: userId },
    data: {
      totalTasksCompleted: Math.max(0, stats.totalTasksCompleted + (completed ? 1 : -1)),
      dailyStats,
      categoryCompletions: categories,
      lastUpdated: new Date()
    }
  });
}

export async function updateStatsOnTaskDelete(userId, task, db = prisma) {
  const overdue = await db.task.count({
    where: { user: userId, id: { not: task.id }, completed: false, dueDate: { lt: new Date() } }
  });
  const stats = await getStats(db, userId);
  await db.userStats.update({
    where: { user: userId },
    data: { totalTasksOverdue: overdue, lastUpdated: new Date() }
  });
  return stats;
}

export async function getComprehensiveStats(userId, db = prisma) {
  const [stats, overdue] = await Promise.all([
    getStats(db, userId),
    db.task.count({ where: { user: userId, completed: false, dueDate: { lt: new Date() } } })
  ]);
  if (stats.totalTasksOverdue !== overdue) {
    await db.userStats.update({ where: { user: userId }, data: { totalTasksOverdue: overdue, lastUpdated: new Date() } });
  }
  return { assigned: stats.totalTasksAssigned, completed: stats.totalTasksCompleted, overdue };
}

export async function updateProductivityOnTaskCreate(userId, task, db = prisma) {
  const score = await getScore(db, userId, task.dueDate);
  const day = new Date(task.dueDate).toLocaleDateString('en-US', { weekday: 'long' });
  await db.productivityScore.update({
    where: { id: score.id },
    data: { dailyScores: adjustDayStat(score.dailyScores, day, 'total', 1) }
  });
}

export async function updateProductivityOnTaskComplete(userId, task, completed, db = prisma) {
  const score = await getScore(db, userId, task.dueDate);
  const day = new Date(task.dueDate).toLocaleDateString('en-US', { weekday: 'long' });
  await db.productivityScore.update({
    where: { id: score.id },
    data: { dailyScores: adjustDayStat(score.dailyScores, day, 'completed', completed ? 1 : -1) }
  });
}

export async function getProductivityScoreData(userId) {
  const score = await getScore(prisma, userId);
  return WEEKDAYS.map(day => {
    const value = score.dailyScores[day] ?? { completed: 0, total: 0 };
    return {
      day,
      completed: value.completed,
      total: value.total,
      score: value.total > 0 ? Math.min(100, Math.round(value.completed / value.total * 100)) : 0
    };
  });
}

async function getBadge(db, userId) {
  return db.badge.upsert({
    where: { user: userId },
    create: {
      user: userId,
      taskCompletionBadge: initialTaskBadge(),
      streakBadge: initialStreakBadge()
    },
    update: {}
  });
}

function updateBadgeProgress(badge, type, value) {
  const isTask = type === 'task';
  const key = isTask ? 'taskCompletionBadge' : 'streakBadge';
  const milestones = isTask ? TASK_MILESTONES : STREAK_MILESTONES;
  const progress = isTask ? badge.totalTasksCompleted : value;
  const state = { ...badge[key] };
  const achieved = [...milestones].reverse().find(item => item.milestone <= progress);
  if (achieved) {
    state.currentLevel = achieved.level;
    state.badgeName = achieved.name;
    state.badgeEmoji = achieved.emoji;
    state.earned = true;
    const next = milestones.find(item => item.level === achieved.level + 1);
    state.nextMilestone = next?.milestone ?? achieved.milestone;
    state.currentProgress = next ? progress - achieved.milestone : 0;
  } else {
    Object.assign(state, isTask ? initialTaskBadge() : initialStreakBadge());
    state.currentProgress = progress;
  }
  return { state, achieved };
}

export async function updateBadgeOnTaskComplete(userId, completed, db = prisma) {
  const badge = await getBadge(db, userId);
  const totalTasksCompleted = Math.max(0, badge.totalTasksCompleted + (completed ? 1 : -1));
  const updatedBadge = { ...badge, totalTasksCompleted };
  const { state, achieved } = updateBadgeProgress(updatedBadge, 'task', 0);
  const badgesEarned = Array.isArray(badge.badgesEarned) ? [...badge.badgesEarned] : [];
  let newlyEarnedBadge = null;
  if (completed && achieved && achieved.level > badge.taskCompletionBadge.currentLevel) {
    if (!badgesEarned.some(item => item.type === 'task' && item.level === achieved.level)) {
      badgesEarned.push({ name: achieved.name, emoji: achieved.emoji, level: achieved.level, type: 'task', earnedAt: new Date() });
    }
    newlyEarnedBadge = { name: achieved.name, emoji: achieved.emoji, type: 'task' };
  }
  const saved = await db.badge.update({
    where: { user: userId },
    data: { totalTasksCompleted, taskCompletionBadge: state, badgesEarned }
  });
  return { badge: saved, newlyEarnedBadge };
}

export async function updateStreakBadge(userId, currentStreak, db = prisma) {
  const badge = await getBadge(db, userId);
  const { state, achieved } = updateBadgeProgress({ ...badge, totalTasksCompleted: badge.totalTasksCompleted }, 'streak', currentStreak);
  const badgesEarned = Array.isArray(badge.badgesEarned) ? [...badge.badgesEarned] : [];
  let newlyEarnedBadge = null;
  if (achieved && achieved.level > badge.streakBadge.currentLevel) {
    if (!badgesEarned.some(item => item.type === 'streak' && item.level === achieved.level)) {
      badgesEarned.push({ name: achieved.name, emoji: achieved.emoji, level: achieved.level, type: 'streak', earnedAt: new Date() });
    }
    newlyEarnedBadge = { name: achieved.name, emoji: achieved.emoji, type: 'streak' };
  }
  const saved = await db.badge.update({
    where: { user: userId },
    data: { currentStreak, streakBadge: state, badgesEarned }
  });
  return { badge: saved, newlyEarnedBadge };
}

export async function updateCompletionStreak(userId, task, completed, db = prisma) {
  if (!completed) return null;
  const existing = await db.completionStreak.upsert({
    where: { user: userId },
    create: { user: userId },
    update: {}
  });
  const completionDate = startOfDay(task.completedAt ?? new Date());
  const dates = existing.completedDates.map(startOfDay);
  if (!dates.some(date => date.getTime() === completionDate.getTime())) dates.push(completionDate);
  const currentStreak = streakLength(dates);
  const updated = await db.completionStreak.update({
    where: { user: userId },
    data: {
      completedDates: dates,
      currentStreak,
      longestStreak: Math.max(existing.longestStreak, currentStreak),
      lastCompletedDate: completionDate
    }
  });
  const badgeResult = await updateStreakBadge(userId, currentStreak, db);
  return badgeResult.newlyEarnedBadge;
}

export async function storeCompletionTime(userId, task, db = prisma) {
  const createdAt = new Date(task.createdAt);
  const completedAt = new Date(task.completedAt);
  const completionTimeHours = (completedAt.getTime() - createdAt.getTime()) / 3600000;
  if (completionTimeHours <= 0) return;
  await db.completionTime.upsert({
    where: { user_taskId: { user: userId, taskId: task.id } },
    create: { user: userId, taskId: task.id, taskTitle: task.title, createdAt, completedAt, completionTimeHours },
    update: { taskTitle: task.title, createdAt, completedAt, completionTimeHours }
  });
}

export async function calculateAverageCompletionTime(userId) {
  const result = await prisma.completionTime.aggregate({
    where: { user: userId },
    _avg: { completionTimeHours: true }
  });
  return Math.round((result._avg.completionTimeHours ?? 0) * 10) / 10;
}

export async function getCompletionStreakData(userId) {
  const streak = await prisma.completionStreak.upsert({
    where: { user: userId },
    create: { user: userId },
    update: {}
  });
  const currentStreak = streakLength(streak.completedDates);
  if (currentStreak !== streak.currentStreak) {
    await prisma.completionStreak.update({
      where: { user: userId },
      data: { currentStreak, longestStreak: Math.max(streak.longestStreak, currentStreak) }
    });
    await updateStreakBadge(userId, currentStreak);
  }
  const activityData = await prisma.$queryRaw`
    SELECT to_char(date_trunc('day', "completedAt"), 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
    FROM tasks
    WHERE user_id = ${userId} AND completed = true AND "completedAt" IS NOT NULL
    GROUP BY date_trunc('day', "completedAt")
    ORDER BY date_trunc('day', "completedAt")
  `;
  return {
    currentStreak,
    longestStreak: Math.max(streak.longestStreak, currentStreak),
    completedDates: streak.completedDates,
    activityData
  };
}

export async function getBadgeData(userId) {
  const badge = await getBadge(prisma, userId);
  const streak = await prisma.completionStreak.findUnique({ where: { user: userId } });
  if (streak) {
    const currentStreak = streakLength(streak.completedDates);
    if (currentStreak !== badge.currentStreak) {
      await updateStreakBadge(userId, currentStreak);
      return getBadgeData(userId);
    }
  }
  const taskMilestone = TASK_MILESTONES.find(item => item.milestone === badge.taskCompletionBadge.nextMilestone);
  const previousTask = TASK_MILESTONES.find(item => item.level === (taskMilestone?.level ?? 1) - 1);
  const streakMilestone = STREAK_MILESTONES.find(item => item.milestone === badge.streakBadge.nextMilestone);
  const previousStreak = STREAK_MILESTONES.find(item => item.level === (streakMilestone?.level ?? 1) - 1);
  const percent = (value, previous, next) => next && next.milestone > (previous?.milestone ?? 0)
    ? Math.min(100, Math.round((value - (previous?.milestone ?? 0)) / (next.milestone - (previous?.milestone ?? 0)) * 100))
    : 0;
  return {
    taskBadge: { name: badge.taskCompletionBadge.badgeName, emoji: badge.taskCompletionBadge.badgeEmoji, level: badge.taskCompletionBadge.currentLevel, earned: badge.taskCompletionBadge.earned },
    taskProgress: { current: badge.totalTasksCompleted, nextMilestone: badge.taskCompletionBadge.nextMilestone, percentage: percent(badge.totalTasksCompleted, previousTask, taskMilestone) },
    streakBadge: { name: badge.streakBadge.badgeName, emoji: badge.streakBadge.badgeEmoji, level: badge.streakBadge.currentLevel, earned: badge.streakBadge.earned },
    streakProgress: { current: badge.currentStreak, nextMilestone: badge.streakBadge.nextMilestone, percentage: percent(badge.currentStreak, previousStreak, streakMilestone) },
    totalCompleted: badge.totalTasksCompleted,
    currentStreak: badge.currentStreak,
    badgesEarned: badge.badgesEarned
  };
}
