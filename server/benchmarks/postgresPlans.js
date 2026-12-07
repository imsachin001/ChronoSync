import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import {
  RESULTS_DIRECTORY,
  getBenchmarkSettings,
  getPostgresBenchmarkUrl
} from './config.js';
import { validateTaskDataset } from './readDataset.js';
import { createWorkloads } from './workloads.js';

const taskColumns = `
  id, title, description, "dueDate", "dueTime", priority, category, tags,
  "estimatedTime", completed, "completedAt", user_id, "overdueNotificationSent",
  "lastNotificationSent", "createdAt", "updatedAt"`;

function makeSql(workload, asOf) {
  const today = new Date(asOf);
  today.setUTCHours(0, 0, 0, 0);
  const nextWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
  const weekAgo = new Date(asOf.getTime() - 7 * 24 * 60 * 60 * 1000);
  const { id } = workload;
  if (id === 'user-tasks-sorted-by-due-date') {
    return {
      text: `SELECT ${taskColumns} FROM tasks WHERE user_id = $1 ORDER BY "dueDate" ASC`,
      values: ['bench-user-001']
    };
  }
  if (id === 'overdue-open-tasks') {
    return {
      text: `SELECT ${taskColumns} FROM tasks WHERE user_id = $1 AND "dueDate" <= $2 AND completed = false`,
      values: ['bench-user-001', today]
    };
  }
  if (id === 'upcoming-open-tasks-seven-days') {
    return {
      text: `SELECT ${taskColumns} FROM tasks WHERE user_id = $1 AND "dueDate" >= $2 AND "dueDate" <= $3 AND completed = false`,
      values: [
        'bench-user-001',
        today,
        nextWeek
      ]
    };
  }
  if (id === 'completed-tasks-sorted-by-completion') {
    return {
      text: `SELECT ${taskColumns} FROM tasks WHERE user_id = $1 AND completed = true ORDER BY "completedAt" DESC`,
      values: ['bench-user-001']
    };
  }
  if (id === 'pending-tasks-legacy-count-label') {
    return {
      text: `SELECT ${taskColumns} FROM tasks WHERE user_id = $1 AND completed = false`,
      values: ['bench-user-001']
    };
  }
  if (id === 'tasks-created-in-last-week') {
    return {
      text: `SELECT ${taskColumns} FROM tasks WHERE user_id = $1 AND "createdAt" >= $2 ORDER BY "createdAt" DESC`,
      values: ['bench-user-001', weekAgo]
    };
  }
  throw new Error(`No PostgreSQL SQL mapping exists for workload ${id}`);
}

export async function inspectPostgresPlans({ phase = 'baseline' } = {}) {
  const settings = getBenchmarkSettings();
  await validateTaskDataset(settings.rowCount);

  const prisma = new PrismaClient({
    datasources: { db: { url: getPostgresBenchmarkUrl() } }
  });
  try {
    await prisma.$connect();
    const rowCount = await prisma.task.count();
    if (rowCount !== settings.rowCount) {
      throw new Error(`Expected ${settings.rowCount} PostgreSQL benchmark rows, found ${rowCount}`);
    }

    const workloads = createWorkloads(settings.asOf).measure;
    const plans = [];
    for (const workload of workloads) {
      const { text, values } = makeSql(workload, settings.asOf);
      const planRows = await prisma.$queryRawUnsafe(
        `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SUMMARY, FORMAT TEXT) ${text}`,
        ...values
      );
      plans.push({
        workload: workload.id,
        description: workload.description,
        sql: text,
        parameters: values.map(value => value instanceof Date ? value.toISOString() : value),
        plan: planRows.map(row => row['QUERY PLAN'])
      });
    }

    const indexes = await prisma.$queryRaw`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'tasks'
      ORDER BY indexname
    `;
    const tableStats = await prisma.$queryRaw`
      SELECT n_live_tup AS estimated_live_rows,
             seq_scan,
             seq_tup_read,
             idx_scan,
             idx_tup_fetch,
             n_tup_ins,
             n_tup_upd,
             n_tup_del
      FROM pg_stat_user_tables
      WHERE schemaname = 'public' AND relname = 'tasks'
    `;

    const report = {
      phase,
      capturedAt: new Date().toISOString(),
      rowCount,
      settings: {
        seed: settings.seed,
        asOf: settings.asOf.toISOString(),
        warmup: settings.warmup,
        iterations: settings.iterations
      },
      indexes,
      tableStats,
      plans
    };

    await mkdir(RESULTS_DIRECTORY, { recursive: true });
    const destination = path.join(RESULTS_DIRECTORY, `postgres-plans-${phase}.json`);
    await writeFile(
      destination,
      `${JSON.stringify(report, (key, value) => typeof value === 'bigint' ? value.toString() : value, 2)}\n`,
      'utf8'
    );
    console.log(`Saved PostgreSQL ${phase} plans to ${destination}`);
    for (const item of plans) {
      const execution = item.plan.find(line => line.includes('Execution Time'));
      console.log(`${item.workload}: ${execution ?? 'execution time missing'}`);
    }
    return report;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('postgresPlans.js')) {
  const phase = process.argv.find(argument => argument.startsWith('--phase='))?.split('=')[1] ?? 'baseline';
  inspectPostgresPlans({ phase }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
