import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { PrismaClient } from '@prisma/client';
import Task from '../models/Task.js';
import {
  getBenchmarkSettings,
  getMongoBenchmarkUri,
  getPostgresBenchmarkUrl
} from './config.js';
import { createWorkloads } from './workloads.js';

function digest(ids) {
  return createHash('sha256').update([...ids].sort().join('\n')).digest('hex');
}

export async function verifyPostgresEquivalence() {
  const settings = getBenchmarkSettings();
  await mongoose.connect(getMongoBenchmarkUri());
  const prisma = new PrismaClient({
    datasources: { db: { url: getPostgresBenchmarkUrl() } }
  });

  try {
    await prisma.$connect();
    const [mongoCount, postgresCount] = await Promise.all([
      Task.countDocuments(),
      prisma.task.count()
    ]);
    if (mongoCount !== settings.rowCount || postgresCount !== settings.rowCount) {
      throw new Error(
        `Expected ${settings.rowCount} rows in each benchmark DB; MongoDB=${mongoCount}, PostgreSQL=${postgresCount}`
      );
    }

    const workloads = createWorkloads(settings.asOf).measure;
    const result = [];
    for (const workload of workloads) {
      const [mongoRows, postgresRows] = await Promise.all([
        workload.runMongo(Task),
        workload.runPostgres(prisma)
      ]);
      const mongoDigest = digest(mongoRows.map(row => String(row._id)));
      const postgresDigest = digest(postgresRows.map(row => row.id));
      if (mongoRows.length !== postgresRows.length || mongoDigest !== postgresDigest) {
        throw new Error(`Result set mismatch for ${workload.id}`);
      }
      result.push({
        workload: workload.id,
        matchingRows: mongoRows.length,
        sha256: mongoDigest
      });
    }
    console.log(`Equivalent results verified for ${result.length} workloads:`);
    for (const item of result) console.log(`${item.workload}: ${item.matchingRows} rows (${item.sha256})`);
    return result;
  } finally {
    await prisma.$disconnect();
    await mongoose.disconnect();
  }
}

if (process.argv[1]?.endsWith('verifyPostgresEquivalence.js')) {
  verifyPostgresEquivalence().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
