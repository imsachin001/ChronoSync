import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { PrismaClient } from '@prisma/client';
import Task from '../models/Task.js';
import {
  DATASET_PATH,
  RESULTS_DIRECTORY,
  getBenchmarkSettings,
  getMongoBenchmarkUri,
  getPostgresBenchmarkUrl
} from './config.js';
import { loadMongoDataset, loadPostgresDataset } from './loadDataset.js';
import { validateTaskDataset } from './readDataset.js';
import { createWorkloads } from './workloads.js';

const SCALE_SIZES = [5000, 10000, 50000, 100000];

function percentile(samples, fraction) {
  const ordered = [...samples].sort((left, right) => left - right);
  return ordered[Math.max(0, Math.ceil(fraction * ordered.length) - 1)];
}

async function sampleQuery(run, warmup, iterations) {
  for (let index = 0; index < warmup; index += 1) {
    await run();
  }

  const samples = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    await run();
    samples.push(performance.now() - started);
  }

  const average = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  return {
    iterations,
    averageMs: Number(average.toFixed(3)),
    p50Ms: Number(percentile(samples, 0.50).toFixed(3)),
    p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
    p99Ms: Number(percentile(samples, 0.99).toFixed(3))
  };
}

function resultId(row, database) {
  return database === 'mongo' ? String(row._id) : row.id;
}

async function validateEquivalentResults(workloads, mongoModel, prisma) {
  for (const workload of workloads) {
    const mongoRows = await workload.runMongo(mongoModel);
    const postgresRows = await workload.runPostgres(prisma);
    const mongoIds = mongoRows.map(row => resultId(row, 'mongo')).sort();
    const postgresIds = postgresRows.map(row => resultId(row, 'postgres')).sort();
    const mongoDigest = createHash('sha256').update(mongoIds.join('\n')).digest('hex');
    const postgresDigest = createHash('sha256').update(postgresIds.join('\n')).digest('hex');

    if (mongoRows.length !== postgresRows.length || mongoDigest !== postgresDigest) {
      throw new Error(`Result mismatch for workload "${workload.id}"`);
    }
  }
}

async function explainMongoWorkloads(workloads) {
  const explanations = [];
  for (const workload of workloads) {
    const plan = await Task.find(workload.mongoFilter)
      .sort(workload.mongoSort ?? {})
      .explain('executionStats');
    const stats = plan.executionStats;
    const stages = [];
    const visit = stage => {
      if (!stage || typeof stage !== 'object') return;
      if (stage.stage) stages.push(stage.stage);
      for (const value of Object.values(stage)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') visit(value);
      }
    };
    visit(stats.executionStages);
    explanations.push({
      workload: workload.id,
      stage: stages.includes('IXSCAN') ? 'IXSCAN' : stages[0] ?? 'UNKNOWN',
      indexUsed: stages.includes('IXSCAN'),
      executionTimeMs: stats.executionTimeMillis,
      documentsExamined: stats.totalDocsExamined,
      indexKeysExamined: stats.totalKeysExamined
    });
  }
  return explanations;
}

async function measureSuite({ suite, database, workloads, settings, mongoModel, prisma, includeExplain }) {
  if (includeExplain && database === 'mongo') {
    return {
      suite,
      database,
      rowCount: await Task.countDocuments(),
      queryPlans: await explainMongoWorkloads(workloads),
      latency: await measureLatency(workloads, database, settings, mongoModel, prisma)
    };
  }

  return {
    suite,
    database,
    rowCount: database === 'mongo' ? await Task.countDocuments() : await prisma.task.count(),
    latency: await measureLatency(workloads, database, settings, mongoModel, prisma)
  };
}

async function measureLatency(workloads, database, settings, mongoModel, prisma) {
  const results = [];
  for (const workload of workloads) {
    const run = () => database === 'mongo'
      ? workload.runMongo(mongoModel)
      : workload.runPostgres(prisma);
    results.push({
      workload: workload.id,
      description: workload.description,
      ...(await sampleQuery(run, settings.warmup, settings.iterations))
    });
  }
  return results;
}

async function runIndexComparison(settings) {
  const workload = createWorkloads(settings.asOf).measure[0];
  const measureHint = async hint => {
    const run = () => Task.find(workload.mongoFilter)
      .sort(workload.mongoSort)
      .hint(hint)
      .lean()
      .exec();
    return sampleQuery(run, settings.warmup, settings.iterations);
  };

  return {
    suite: 'index-comparison',
    database: 'mongo',
    rowCount: await Task.countDocuments(),
    note: 'Forces natural scan and existing index via query hints; does not drop indexes.',
    naturalScan: await measureHint({ $natural: 1 }),
    indexed: await measureHint({ user: 1, dueDate: 1 })
  };
}

function normalizeSuites(suite) {
  if (suite === 'measure') return ['measure'];
  if (suite === 'scale') return ['scale'];
  if (suite === 'index-comparison') return ['index-comparison'];
  if (suite === 'compare') return ['measure', 'scale'];
  throw new Error('Supported suites: compare, measure, scale, index-comparison');
}

export async function runBenchmark({ suite = 'compare', databases = ['mongo', 'postgres'] } = {}) {
  const settings = getBenchmarkSettings();
  if (!Array.isArray(databases) || databases.length === 0 ||
      databases.some(database => !['mongo', 'postgres'].includes(database))) {
    throw new Error('Databases must be selected from mongo and postgres');
  }
  if (new Set(databases).size !== databases.length) {
    throw new Error('A database may only be selected once');
  }
  const mongoUri = databases.includes('mongo') ? getMongoBenchmarkUri() : null;
  const postgresUrl = databases.includes('postgres') ? getPostgresBenchmarkUrl() : null;
  const suites = normalizeSuites(suite);
  const mongoOnly = suites.includes('index-comparison');
  if (mongoOnly && databases.some(database => database !== 'mongo')) {
    throw new Error('The index-comparison suite is MongoDB-only');
  }

  const scaleSizes = SCALE_SIZES.filter(size => size <= settings.rowCount);
  if (suites.includes('scale') && scaleSizes.length === 0) {
    throw new Error('BENCHMARK_ROWS must be at least 5000 to run the scale suite');
  }
  const expectedRows = suites.includes('measure') || mongoOnly
    ? settings.rowCount
    : Math.max(...scaleSizes);
  try {
    await validateTaskDataset(expectedRows);
  } catch (error) {
    throw new Error(`Canonical dataset is invalid; run npm run benchmark:generate first (${error.message})`);
  }

  let prisma;
  const results = [];
  try {
    if (mongoUri) await mongoose.connect(mongoUri);
    if (postgresUrl) {
      prisma = new PrismaClient({ datasources: { db: { url: postgresUrl } } });
      await prisma.$connect();
    }

    if (mongoOnly) {
      await loadMongoDataset(settings.rowCount);
      results.push(await runIndexComparison(settings));
    } else {
      for (const currentSuite of suites) {
        const sizes = currentSuite === 'measure' ? [settings.rowCount] : scaleSizes;
        for (const rowCount of sizes) {
          const workloads = createWorkloads(settings.asOf)[currentSuite];
          for (const database of databases) {
            if (database === 'mongo') await loadMongoDataset(rowCount);
            else await loadPostgresDataset(rowCount);
          }

          if (databases.length === 2) {
            await validateEquivalentResults(workloads, Task, prisma);
          }

          for (const database of databases) {
            results.push(await measureSuite({
              suite: currentSuite,
              database,
              workloads,
              settings,
              mongoModel: Task,
              prisma,
              includeExplain: currentSuite === 'measure'
            }));
          }
        }
      }
    }
  } finally {
    if (prisma) await prisma.$disconnect();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }

  const report = {
    generatedAt: new Date().toISOString(),
    dataset: {
      path: path.relative(process.cwd(), DATASET_PATH),
      seed: settings.seed,
      rows: expectedRows,
      asOf: settings.asOf.toISOString()
    },
    warmupIterations: settings.warmup,
    measuredIterations: settings.iterations,
    results
  };

  await mkdir(RESULTS_DIRECTORY, { recursive: true });
  const fileName = `benchmark-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const reportPath = path.join(RESULTS_DIRECTORY, fileName);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  for (const result of results) {
    if (result.latency) {
      for (const metric of result.latency) {
        console.log(
          `${result.database} ${result.suite} (${result.rowCount}) ${metric.workload}: ` +
          `avg ${metric.averageMs}ms | p50 ${metric.p50Ms}ms | p95 ${metric.p95Ms}ms | p99 ${metric.p99Ms}ms`
        );
      }
    } else {
      console.log(`${result.database} ${result.suite} (${result.rowCount}) saved in report`);
    }
  }
  console.log(`Benchmark report: ${reportPath}`);
  return report;
}

if (process.argv[1]?.endsWith('run.js')) {
  const suite = process.argv.find(argument => argument.startsWith('--suite='))?.split('=')[1] ?? 'compare';
  const databasesArgument = process.argv.find(argument => argument.startsWith('--databases='))?.split('=')[1];
  const databases = databasesArgument ? databasesArgument.split(',') : ['mongo', 'postgres'];

  runBenchmark({ suite, databases }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
