import 'dotenv/config';
import mongoose from 'mongoose';
import { prisma } from '../config/prisma.js';
import { getLocalAppDatabaseUrl } from '../utils/postgresAppConfig.js';

const BATCH_SIZE = 500;

function idOf(value) {
  return value == null ? null : String(value);
}

function dateOr(value, fallback = null) {
  if (value == null) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function plainObject(value) {
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, item]) => [key, plainObject(item)]));
  if (Array.isArray(value)) return value.map(item => item && typeof item === 'object' ? plainObject(item) : item);
  if (value instanceof Date) return value.toISOString();
  if (value?._bsontype === 'ObjectId') return String(value);
  if (value && typeof value === 'object' && !value._bsontype) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, plainObject(item)])
    );
  }
  return value;
}

async function* batches(cursor) {
  let batch = [];
  for await (const document of cursor) {
    batch.push(document);
    if (batch.length === BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

async function migrateCollection(collection, convert, insert) {
  let count = 0;
  for await (const batch of batches(collection.find({}).batchSize(BATCH_SIZE))) {
    const records = batch.map(convert).filter(Boolean);
    if (records.length) await insert(records);
    count += records.length;
  }
  return count;
}

function ownerId(record, field = 'user') {
  return record[field] == null ? null : String(record[field]);
}

async function ensureOwners(sourceDb) {
  const userIds = new Set();
  const references = [
    ['tasks', 'user'],
    ['noteforms', 'user'],
    ['chats', 'user'],
    ['userstats', 'user'],
    ['productivityscores', 'user'],
    ['completionstreaks', 'user'],
    ['completiontimes', 'user'],
    ['badges', 'user'],
    ['schedulejobs', 'userId']
  ];
  for (const [collectionName, field] of references) {
    const values = await sourceDb.collection(collectionName).distinct(field);
    for (const value of values) if (value != null && String(value)) userIds.add(String(value));
  }
  const users = [...userIds].map(id => ({ id }));
  for (let offset = 0; offset < users.length; offset += BATCH_SIZE) {
    await prisma.user.createMany({ data: users.slice(offset, offset + BATCH_SIZE), skipDuplicates: true });
  }
  return userIds.size;
}

async function verifyCollectionIds(sourceCollection, prismaModel, label) {
  let sourceCount = 0;
  let missingCount = 0;
  for await (const batch of batches(sourceCollection.find({}, { projection: { _id: 1 } }).batchSize(BATCH_SIZE))) {
    const ids = batch.map(doc => idOf(doc._id)).filter(Boolean);
    sourceCount += ids.length;
    const present = new Set();
    for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
      const rows = await prismaModel.findMany({
        where: { id: { in: ids.slice(offset, offset + BATCH_SIZE) } },
        select: { id: true }
      });
      for (const row of rows) present.add(row.id);
    }
    missingCount += ids.filter(id => !present.has(id)).length;
  }
  if (missingCount) {
    throw new Error(`Transfer verification found ${missingCount} missing ${label} IDs out of ${sourceCount}`);
  }
  return { source: sourceCount, matched: sourceCount - missingCount };
}

async function main() {
  const targetUrl = getLocalAppDatabaseUrl();
  const sourceUrl = process.env.MONGO_URI;
  if (!sourceUrl) throw new Error('MONGO_URI must be configured as the read-only migration source');

  await mongoose.connect(sourceUrl, { readPreference: 'secondaryPreferred' });
  const sourceDb = mongoose.connection.db;
  if (!sourceDb) throw new Error('MongoDB source database connection did not expose a database handle');
  await prisma.$connect();

  console.log('Starting read-only MongoDB to PostgreSQL application transfer.');
  console.log(`Target: ${new URL(targetUrl).hostname}:${new URL(targetUrl).port}/${new URL(targetUrl).pathname.slice(1)}`);

  const legacyAccounts = await migrateCollection(
    sourceDb.collection('users'),
    doc => ({
      id: idOf(doc._id),
      name: doc.name ?? null,
      email: doc.email ?? null,
      password: doc.password ?? null,
      createdAt: dateOr(doc.createdAt, new Date())
    }),
    records => prisma.legacyAccount.createMany({ data: records, skipDuplicates: true })
  );
  const owners = await ensureOwners(sourceDb);

  const tasks = await migrateCollection(
    sourceDb.collection('tasks'),
    doc => ({
      id: idOf(doc._id),
      title: doc.title,
      description: doc.description ?? null,
      dueDate: dateOr(doc.dueDate),
      dueTime: doc.dueTime ?? '',
      priority: ['low', 'medium', 'high'].includes(doc.priority) ? doc.priority : 'medium',
      category: doc.category ?? 'Uncategorized',
      tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
      estimatedTime: doc.estimatedTime ?? null,
      completed: Boolean(doc.completed),
      completedAt: dateOr(doc.completedAt),
      user: ownerId(doc),
      overdueNotificationSent: Boolean(doc.overdueNotificationSent),
      lastNotificationSent: dateOr(doc.lastNotificationSent),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.task.createMany({ data: records, skipDuplicates: true })
  );

  const notes = await migrateCollection(
    sourceDb.collection('noteforms'),
    doc => ({
      id: idOf(doc._id),
      title: doc.title ?? '',
      content: doc.content ?? '',
      pinned: Boolean(doc.pinned),
      tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
      archived: Boolean(doc.archived),
      trashed: Boolean(doc.trashed),
      reminder: dateOr(doc.reminder),
      reminderNotificationSent: Boolean(doc.reminderNotificationSent),
      user: ownerId(doc),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.note.createMany({ data: records, skipDuplicates: true })
  );

  let chatCount = 0;
  let messageCount = 0;
  for await (const batch of batches(sourceDb.collection('chats').find({}).batchSize(BATCH_SIZE))) {
    const chats = [];
    const messages = [];
    for (const doc of batch) {
      const id = idOf(doc._id);
      chats.push({
        id,
        title: doc.title ?? 'Untitled Chat',
        user: ownerId(doc),
        createdAt: dateOr(doc.createdAt, new Date()),
        updatedAt: dateOr(doc.updatedAt, new Date())
      });
      for (const [position, message] of (doc.messages ?? []).entries()) {
        if (!['system', 'user', 'ai'].includes(message.type) || typeof message.content !== 'string') continue;
        messages.push({
          id: idOf(message._id) ?? `${id}-${position}`,
          chatId: id,
          position,
          type: message.type,
          content: message.content,
          timestamp: dateOr(message.timestamp, new Date())
        });
      }
    }
    if (chats.length) await prisma.chat.createMany({ data: chats, skipDuplicates: true });
    if (messages.length) await prisma.chatMessage.createMany({ data: messages, skipDuplicates: true });
    chatCount += chats.length;
    messageCount += messages.length;
  }

  const stats = await migrateCollection(
    sourceDb.collection('userstats'),
    doc => ({
      id: idOf(doc._id),
      user: ownerId(doc),
      totalTasksAssigned: Number(doc.totalTasksAssigned ?? 0),
      totalTasksCompleted: Number(doc.totalTasksCompleted ?? 0),
      totalTasksOverdue: Number(doc.totalTasksOverdue ?? 0),
      dailyStats: plainObject(doc.dailyStats ?? []),
      categoryCompletions: plainObject(doc.categoryCompletions ?? {}),
      lastUpdated: dateOr(doc.lastUpdated, new Date()),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.userStats.createMany({ data: records, skipDuplicates: true })
  );

  const productivityScores = await migrateCollection(
    sourceDb.collection('productivityscores'),
    doc => ({
      id: idOf(doc._id),
      user: ownerId(doc),
      weekStart: dateOr(doc.weekStart, new Date()),
      weekEnd: dateOr(doc.weekEnd, new Date()),
      dailyScores: plainObject(doc.dailyScores ?? {}),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.productivityScore.createMany({ data: records, skipDuplicates: true })
  );

  const completionStreaks = await migrateCollection(
    sourceDb.collection('completionstreaks'),
    doc => ({
      id: idOf(doc._id),
      user: ownerId(doc),
      currentStreak: Number(doc.currentStreak ?? 0),
      longestStreak: Number(doc.longestStreak ?? 0),
      lastCompletedDate: dateOr(doc.lastCompletedDate),
      completedDates: (doc.completedDates ?? []).map(date => dateOr(date)).filter(Boolean),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.completionStreak.createMany({ data: records, skipDuplicates: true })
  );

  const completionTimes = await migrateCollection(
    sourceDb.collection('completiontimes'),
    doc => ({
      id: idOf(doc._id),
      user: ownerId(doc),
      taskId: idOf(doc.taskId),
      taskTitle: doc.taskTitle ?? '',
      createdAt: dateOr(doc.createdAt, new Date()),
      completedAt: dateOr(doc.completedAt, new Date()),
      completionTimeHours: Number(doc.completionTimeHours ?? 0),
      recordCreatedAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    async records => {
      const taskIds = [...new Set(records.map(record => record.taskId).filter(Boolean))];
      const existing = new Set();
      for (let index = 0; index < taskIds.length; index += BATCH_SIZE) {
        const found = await prisma.task.findMany({
          where: { id: { in: taskIds.slice(index, index + BATCH_SIZE) } },
          select: { id: true }
        });
        for (const task of found) existing.add(task.id);
      }
      const valid = records.map(record => ({ ...record, taskId: existing.has(record.taskId) ? record.taskId : null }));
      await prisma.completionTime.createMany({ data: valid, skipDuplicates: true });
    }
  );

  const badges = await migrateCollection(
    sourceDb.collection('badges'),
    doc => ({
      id: idOf(doc._id),
      user: ownerId(doc),
      taskCompletionBadge: plainObject(doc.taskCompletionBadge ?? {}),
      streakBadge: plainObject(doc.streakBadge ?? {}),
      totalTasksCompleted: Number(doc.totalTasksCompleted ?? 0),
      currentStreak: Number(doc.currentStreak ?? 0),
      badgesEarned: plainObject(doc.badgesEarned ?? []),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.badge.createMany({ data: records, skipDuplicates: true })
  );

  const scheduleJobs = await migrateCollection(
    sourceDb.collection('schedulejobs'),
    doc => ({
      id: idOf(doc._id),
      bullJobId: String(doc.bullJobId),
      userId: String(doc.userId),
      prompt: doc.prompt ?? null,
      status: ['pending', 'processing', 'completed', 'failed'].includes(doc.status) ? doc.status : 'pending',
      response: doc.response ?? null,
      source: doc.source ?? null,
      model: doc.model ?? null,
      errorMessage: doc.errorMessage ?? null,
      expiresAt: dateOr(doc.expiresAt, new Date(Date.now() + 3600000)),
      createdAt: dateOr(doc.createdAt, new Date()),
      updatedAt: dateOr(doc.updatedAt, new Date())
    }),
    records => prisma.scheduleJob.createMany({ data: records, skipDuplicates: true })
  );

  const verification = {
    legacyAccounts: await verifyCollectionIds(sourceDb.collection('users'), prisma.legacyAccount, 'legacy account'),
    tasks: await verifyCollectionIds(sourceDb.collection('tasks'), prisma.task, 'task'),
    notes: await verifyCollectionIds(sourceDb.collection('noteforms'), prisma.note, 'note'),
    chats: await verifyCollectionIds(sourceDb.collection('chats'), prisma.chat, 'chat'),
    userStats: await verifyCollectionIds(sourceDb.collection('userstats'), prisma.userStats, 'user stats'),
    productivityScores: await verifyCollectionIds(sourceDb.collection('productivityscores'), prisma.productivityScore, 'productivity score'),
    completionStreaks: await verifyCollectionIds(sourceDb.collection('completionstreaks'), prisma.completionStreak, 'completion streak'),
    completionTimes: await verifyCollectionIds(sourceDb.collection('completiontimes'), prisma.completionTime, 'completion time'),
    badges: await verifyCollectionIds(sourceDb.collection('badges'), prisma.badge, 'badge'),
    scheduleJobs: await verifyCollectionIds(sourceDb.collection('schedulejobs'), prisma.scheduleJob, 'schedule job')
  };

  console.log(JSON.stringify({
    transferred: {
      owners,
      legacyAccounts,
      tasks,
      notes,
      chats: chatCount,
      chatMessages: messageCount,
      userStats: stats,
      productivityScores,
      completionStreaks,
      completionTimes,
      badges,
      scheduleJobs,
      chatMessages: messageCount
    },
    verification
  }, null, 2));
}

main()
  .catch(error => {
    console.error('MongoDB to PostgreSQL transfer failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    if (mongoose.connection.readyState) await mongoose.disconnect();
  });
