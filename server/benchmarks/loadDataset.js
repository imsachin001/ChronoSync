import mongoose from 'mongoose';
import { PrismaClient } from '@prisma/client';
import Task from '../models/Task.js';
import { BENCHMARK_DATABASE, getMongoBenchmarkUri, getPostgresBenchmarkUrl } from './config.js';
import { readTaskBatches, validateTaskDataset } from './readDataset.js';

async function validateRowCount(rowCount) {
  if (!Number.isSafeInteger(rowCount) || rowCount < 1 || rowCount > 100000) {
    throw new Error('rowCount must be a positive integer no greater than 100000');
  }
  await validateTaskDataset(rowCount);
}

function assertConnectedMongoIsBenchmarkDatabase() {
  const connection = mongoose.connection;
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(connection.host);
  if (connection.name !== BENCHMARK_DATABASE || !isLoopback || connection.port !== 27018) {
    throw new Error('Refusing to modify a MongoDB connection outside the local benchmark database');
  }
}

export async function loadMongoDataset(rowCount) {
  const uri = getMongoBenchmarkUri();
  await validateRowCount(rowCount);
  const ownsConnection = mongoose.connection.readyState === 0;
  if (ownsConnection) await mongoose.connect(uri);
  else assertConnectedMongoIsBenchmarkDatabase();
  try {
    await Task.init();
    await Task.deleteMany({});

    let inserted = 0;
    for await (const batch of readTaskBatches(rowCount)) {
      await Task.insertMany(batch, { ordered: true });
      inserted += batch.length;
    }

    const actualCount = await Task.countDocuments();
    if (actualCount !== rowCount || inserted !== rowCount) {
      throw new Error(`MongoDB seed count mismatch: expected ${rowCount}, got ${actualCount}`);
    }
    return actualCount;
  } finally {
    if (ownsConnection) await mongoose.disconnect();
  }
}

export async function loadPostgresDataset(rowCount) {
  const url = getPostgresBenchmarkUrl();
  await validateRowCount(rowCount);
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    await prisma.task.deleteMany({});

    let inserted = 0;
    for await (const batch of readTaskBatches(rowCount)) {
      const records = batch.map(({ _id, ...task }) => ({ id: _id, ...task }));
      await prisma.task.createMany({ data: records });
      inserted += records.length;
    }

    const actualCount = await prisma.task.count();
    if (actualCount !== rowCount || inserted !== rowCount) {
      throw new Error(`PostgreSQL seed count mismatch: expected ${rowCount}, got ${actualCount}`);
    }
    await prisma.$executeRawUnsafe('ANALYZE tasks');
    return actualCount;
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const database = process.argv.find(argument => argument.startsWith('--database='))?.split('=')[1];
  const rowsArgument = process.argv.find(argument => argument.startsWith('--rows='))?.split('=')[1];
  const rows = Number(rowsArgument ?? process.env.BENCHMARK_ROWS ?? 100000);
  if (!Number.isSafeInteger(rows) || rows < 1 || rows > 100000) {
    throw new Error('--rows must be a positive integer no greater than 100000');
  }

  if (database === 'mongo') {
    console.log(`Loaded ${await loadMongoDataset(rows)} rows into the isolated MongoDB benchmark database.`);
  } else if (database === 'postgres') {
    console.log(`Loaded ${await loadPostgresDataset(rows)} rows into the isolated PostgreSQL benchmark database.`);
  } else {
    throw new Error('Specify --database=mongo or --database=postgres');
  }
}

if (process.argv[1]?.endsWith('loadDataset.js')) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
