import { PrismaClient } from '@prisma/client';
import { getPostgresBenchmarkUrl } from './config.js';

const indexes = [
  `CREATE INDEX IF NOT EXISTS "bench_tasks_open_due_idx"
    ON tasks (user_id, "dueDate")
    WHERE completed = false`,
  `CREATE INDEX IF NOT EXISTS "bench_tasks_user_created_desc_idx"
    ON tasks (user_id, "createdAt" DESC)`
];

const benchmarkIndexes = [
  '"bench_tasks_open_due_idx"',
  '"bench_tasks_completed_sort_idx"',
  '"bench_tasks_user_created_desc_idx"',
  '"bench_tasks_pending_user_idx"',
  '"bench_tasks_user_completed_due_idx"'
];

export async function optimizeBenchmarkPostgres() {
  const prisma = new PrismaClient({
    datasources: { db: { url: getPostgresBenchmarkUrl() } }
  });
  try {
    await prisma.$connect();
    const rowCount = await prisma.task.count();
    if (rowCount !== 100000) {
      throw new Error(`Refusing index changes: expected 100000 isolated benchmark rows, found ${rowCount}`);
    }

    if (process.argv.includes('--baseline')) {
      for (const index of benchmarkIndexes) {
        await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS public.${index}`);
      }
      await prisma.$executeRawUnsafe('ANALYZE tasks');
      console.log('Removed only benchmark-added indexes and refreshed stats; baseline indexes/data retained.');
    } else {
      await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS public."bench_tasks_completed_sort_idx"');
      await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS public."bench_tasks_pending_user_idx"');
      await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS public."bench_tasks_user_completed_due_idx"');
      for (const statement of indexes) {
        await prisma.$executeRawUnsafe(statement);
      }
      await prisma.$executeRawUnsafe('ANALYZE tasks');
      console.log(`Applied ${indexes.length} benchmark indexes and refreshed PostgreSQL statistics for ${rowCount} rows.`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('optimizePostgres.js')) {
  optimizeBenchmarkPostgres().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
