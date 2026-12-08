import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
import { readTaskBatches } from './readDataset.js';

const BENCHMARK_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(BENCHMARK_DIR, 'apiServer.js');
const SERVER_PORTS = { mongo: 43171, postgres: 43172 };
const CONCURRENCY_LEVELS = [100, 500, 1000];
const BURSTS_PER_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 120000;
const API_FIXTURE_USER = 'bench-api-user-001';
const API_FIXTURE_ROWS = 100;
const TASK_FIELDS = [
  '_id',
  'title',
  'description',
  'dueDate',
  'dueTime',
  'priority',
  'category',
  'tags',
  'estimatedTime',
  'completed',
  'completedAt',
  'user',
  'overdueNotificationSent',
  'lastNotificationSent',
  'createdAt',
  'updatedAt'
];

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

function postgresUrlWithPoolSize(uri) {
  const parsed = new URL(uri);
  parsed.searchParams.set('connection_limit', '20');
  return parsed.toString();
}

async function createApiFixture(settings) {
  const mongoUri = getMongoBenchmarkUri();
  const postgresUrl = getPostgresBenchmarkUrl();
  const prisma = new PrismaClient({
    datasources: { db: { url: postgresUrlWithPoolSize(postgresUrl) } }
  });
  let postgresUserCreated = false;
  let fixtureUserWasConfirmedEmpty = false;

  await mongoose.connect(mongoUri);
  try {
    await prisma.$connect();
    const [mongoCount, postgresCount, mongoFixtureCount, postgresFixtureCount] = await Promise.all([
      Task.countDocuments(),
      prisma.task.count(),
      Task.countDocuments({ user: API_FIXTURE_USER }),
      prisma.task.count({ where: { user: API_FIXTURE_USER } })
    ]);
    if (mongoCount !== settings.rowCount || postgresCount !== settings.rowCount) {
      throw new Error(
        `Expected ${settings.rowCount} canonical rows before fixture setup; MongoDB=${mongoCount}, PostgreSQL=${postgresCount}`
      );
    }
    if (mongoFixtureCount !== 0 || postgresFixtureCount !== 0) {
      throw new Error('Refusing to overwrite an existing API benchmark fixture');
    }
    fixtureUserWasConfirmedEmpty = true;

    const hasTaskOwnerForeignKey = await prisma.$queryRaw`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.table_constraints
        WHERE table_schema = current_schema()
          AND table_name = 'tasks'
          AND constraint_type = 'FOREIGN KEY'
      ) AS present
    `;
    if (hasTaskOwnerForeignKey[0]?.present) {
      const existingUsers = await prisma.user.count({ where: { id: API_FIXTURE_USER } });
      if (existingUsers !== 0) {
        throw new Error('Refusing to overwrite an existing API benchmark fixture user');
      }
      await prisma.user.create({ data: { id: API_FIXTURE_USER } });
      postgresUserCreated = true;
    }

    const fixtureRows = [];
    for await (const batch of readTaskBatches(API_FIXTURE_ROWS)) {
      for (const task of batch) {
        fixtureRows.push({
          ...task,
          _id: (100000 + fixtureRows.length).toString(16).padStart(24, '0'),
          user: API_FIXTURE_USER
        });
      }
    }

    await Task.insertMany(fixtureRows);
    await prisma.task.createMany({
      data: fixtureRows.map(({ _id, ...task }) => ({ id: _id, ...task }))
    });
    return async () => {
      try {
        await Task.deleteMany({ user: API_FIXTURE_USER });
        await prisma.task.deleteMany({ where: { user: API_FIXTURE_USER } });
        if (postgresUserCreated) {
          await prisma.user.delete({ where: { id: API_FIXTURE_USER } });
        }
        const [
          remainingMongoCount,
          remainingPostgresCount,
          remainingMongoFixtureRows,
          remainingPostgresFixtureRows
        ] = await Promise.all([
          Task.countDocuments(),
          prisma.task.count(),
          Task.countDocuments({ user: API_FIXTURE_USER }),
          prisma.task.count({ where: { user: API_FIXTURE_USER } })
        ]);
        if (remainingMongoCount !== settings.rowCount ||
            remainingPostgresCount !== settings.rowCount ||
            remainingMongoFixtureRows !== 0 ||
            remainingPostgresFixtureRows !== 0) {
          throw new Error(
            `Fixture cleanup verification failed; MongoDB=${remainingMongoCount} (${remainingMongoFixtureRows} fixture rows), PostgreSQL=${remainingPostgresCount} (${remainingPostgresFixtureRows} fixture rows)`
          );
        }
      } finally {
        await prisma.$disconnect();
        await mongoose.disconnect();
      }
    };
  } catch (error) {
    if (fixtureUserWasConfirmedEmpty) {
      await Task.deleteMany({ user: API_FIXTURE_USER });
      await prisma.task.deleteMany({ where: { user: API_FIXTURE_USER } });
      if (postgresUserCreated) {
        await prisma.user.deleteMany({ where: { id: API_FIXTURE_USER } });
      }
    }
    await prisma.$disconnect();
    await mongoose.disconnect();
    throw error;
  }
}

function canonicalDigest(tasks) {
  const canonical = tasks.map(task => Object.fromEntries(
    TASK_FIELDS.map(field => [field, task[field] ?? null])
  )).sort((left, right) => left._id.localeCompare(right._id));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function request(port, { captureBody = false } = {}) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const chunks = [];
    let responseBytes = 0;
    const req = http.get({
      host: '127.0.0.1',
      port,
      path: '/api/tasks',
      agent: false,
      headers: { Accept: 'application/json' }
    }, res => {
      res.on('data', chunk => {
        responseBytes += chunk.length;
        if (captureBody) chunks.push(chunk);
      });
      res.on('end', () => {
        const queryMilliseconds = Number(res.headers['x-benchmark-db-query-ms']);
        const taskCount = Number(res.headers['x-benchmark-task-count']);
        resolve({
          statusCode: res.statusCode ?? 0,
          latencyMilliseconds: performance.now() - startedAt,
          queryMilliseconds: Number.isFinite(queryMilliseconds) ? queryMilliseconds : null,
          taskCount: Number.isSafeInteger(taskCount) ? taskCount : null,
          responseBytes,
          body: captureBody ? Buffer.concat(chunks).toString('utf8') : undefined
        });
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('request timed out')));
    req.once('error', reject);
  });
}

async function waitForServer(child, port) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Benchmark API server exited with code ${child.exitCode}`);
    }
    try {
      const result = await requestHealth(port);
      if (result.database) return;
    } catch {
      await delay(200);
    }
  }
  throw new Error(`Timed out waiting for benchmark API server on port ${port}`);
}

function requestHealth(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/__benchmark/health', agent: false }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error(`Health request returned ${res.statusCode}`);
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.setTimeout(1000, () => req.destroy(new Error('health request timed out')));
    req.once('error', reject);
  });
}

async function startServer(database) {
  const port = SERVER_PORTS[database];
  const child = spawn(process.execPath, [
    SERVER_PATH,
    `--database=${database}`,
    `--port=${port}`
  ], {
    cwd: path.resolve(BENCHMARK_DIR, '..'),
    stdio: ['pipe', 'ignore', 'inherit']
  });
  await waitForServer(child, port);
  return { child, port };
}

async function stopServer(server) {
  if (server.child.exitCode !== null) return;
  server.child.stdin.write('stop\n');
  const exited = await Promise.race([
    new Promise(resolve => server.child.once('exit', () => resolve(true))),
    delay(10000).then(() => false)
  ]);
  if (!exited) {
    server.child.kill();
    throw new Error('Benchmark API server did not stop cleanly');
  }
}

function assertTaskListProbe(probe, expectedCount) {
  if (probe.statusCode !== 200) {
    throw new Error(`Task-list warmup returned HTTP ${probe.statusCode}`);
  }
  const tasks = JSON.parse(probe.body);
  if (!Array.isArray(tasks) || tasks.length !== expectedCount || probe.taskCount !== expectedCount) {
    throw new Error(`Expected ${expectedCount} task rows; response had ${tasks.length} and header had ${probe.taskCount}`);
  }
  for (let index = 1; index < tasks.length; index += 1) {
    if (tasks[index - 1].dueDate > tasks[index].dueDate) {
      throw new Error('Task-list response is not sorted by due date ascending');
    }
  }
  return { taskCount: tasks.length, digest: canonicalDigest(tasks), responseBytes: probe.responseBytes };
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)];
}

function summarize(values) {
  if (!values.length) return null;
  return {
    average: values.reduce((total, value) => total + value, 0) / values.length,
    p50: percentile(values, 0.50),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99)
  };
}

async function runBurst(server, concurrency, expectedTaskCount, expectedBytes) {
  const startedAt = performance.now();
  const results = await Promise.allSettled(
    Array.from({ length: concurrency }, () => request(server.port))
  );
  const durationMilliseconds = performance.now() - startedAt;
  const completed = [];
  const errors = [];

  for (const result of results) {
    if (result.status === 'rejected') {
      errors.push(result.reason.message);
      continue;
    }
    const response = result.value;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      errors.push(`HTTP ${response.statusCode}`);
    } else if (response.taskCount !== expectedTaskCount) {
      errors.push(`Expected ${expectedTaskCount} rows, received ${response.taskCount}`);
    } else if (response.responseBytes !== expectedBytes) {
      errors.push(`Expected ${expectedBytes} response bytes, received ${response.responseBytes}`);
    } else if (response.queryMilliseconds === null) {
      errors.push('Missing database query timing header');
    }
    completed.push(response);
  }

  const valid = completed.filter(response =>
    response.statusCode >= 200 &&
    response.statusCode < 300 &&
    response.taskCount === expectedTaskCount &&
    response.responseBytes === expectedBytes &&
    response.queryMilliseconds !== null
  );
  const latency = valid.map(response => response.latencyMilliseconds);
  const databaseTime = valid.map(response => response.queryMilliseconds);

  return {
    concurrency,
    requests: concurrency,
    durationMilliseconds,
    throughputRequestsPerSecond: concurrency / (durationMilliseconds / 1000),
    errorCount: errors.length,
    errorRatePercent: errors.length / concurrency * 100,
    errors: errors.slice(0, 10),
    responseBytesPerRequest: expectedBytes,
    totalResponseBytes: completed.reduce((total, response) => total + response.responseBytes, 0),
    apiLatencyMilliseconds: summarize(latency),
    databaseQueryRoundTripMilliseconds: summarize(databaseTime),
    apiLatencySamples: latency,
    databaseQueryRoundTripSamples: databaseTime
  };
}

function aggregateBursts(bursts) {
  const apiLatencySamples = bursts.flatMap(burst => burst.apiLatencySamples);
  const databaseQueryRoundTripSamples = bursts.flatMap(burst => burst.databaseQueryRoundTripSamples);
  const requests = bursts.reduce((total, burst) => total + burst.requests, 0);
  const durationMilliseconds = bursts.reduce((total, burst) => total + burst.durationMilliseconds, 0);
  const errorCount = bursts.reduce((total, burst) => total + burst.errorCount, 0);
  return {
    concurrency: bursts[0].concurrency,
    bursts: bursts.map(({
      apiLatencySamples: _apiLatencySamples,
      databaseQueryRoundTripSamples: _databaseQueryRoundTripSamples,
      ...burst
    }) => burst),
    requests,
    durationMilliseconds,
    throughputRequestsPerSecond: requests / (durationMilliseconds / 1000),
    errorCount,
    errorRatePercent: errorCount / requests * 100,
    responseBytesPerRequest: bursts[0].responseBytesPerRequest,
    totalResponseBytes: bursts.reduce((total, burst) => total + burst.totalResponseBytes, 0),
    apiLatencyMilliseconds: summarize(apiLatencySamples),
    databaseQueryRoundTripMilliseconds: summarize(databaseQueryRoundTripSamples)
  };
}

async function main() {
  const settings = getBenchmarkSettings();
  const servers = {};
  let cleanupFixture;
  let report;
  try {
    cleanupFixture = await createApiFixture(settings);
    servers.mongo = await startServer('mongo');
    servers.postgres = await startServer('postgres');

    const probes = {};
    for (const database of ['mongo', 'postgres']) {
      const result = await request(servers[database].port, { captureBody: true });
      probes[database] = assertTaskListProbe(result, API_FIXTURE_ROWS);
    }
    if (probes.mongo.taskCount !== probes.postgres.taskCount ||
        probes.mongo.digest !== probes.postgres.digest) {
      throw new Error('MongoDB and PostgreSQL task-list results are not semantically equivalent');
    }

    const levels = [];
    for (let levelIndex = 0; levelIndex < CONCURRENCY_LEVELS.length; levelIndex += 1) {
      const concurrency = CONCURRENCY_LEVELS[levelIndex];
      const bursts = { mongo: [], postgres: [] };
      for (let burstIndex = 0; burstIndex < BURSTS_PER_CONCURRENCY; burstIndex += 1) {
        const postgresFirst = (levelIndex + burstIndex) % 2 === 1;
        const order = postgresFirst ? ['postgres', 'mongo'] : ['mongo', 'postgres'];
        for (const database of order) {
          const measurement = await runBurst(
            servers[database],
            concurrency,
            probes[database].taskCount,
            probes[database].responseBytes
          );
          bursts[database].push(measurement);
          console.log(`${database} concurrency=${concurrency} burst=${burstIndex + 1}: ` +
            `avg=${measurement.apiLatencyMilliseconds?.average?.toFixed(2) ?? 'n/a'}ms, ` +
            `p95=${measurement.apiLatencyMilliseconds?.p95?.toFixed(2) ?? 'n/a'}ms, ` +
            `errors=${measurement.errorCount}/${concurrency}`);
          if (measurement.errorCount > 0) {
            throw new Error(`Stopping after errors at ${database} concurrency ${concurrency}`);
          }
        }
      }
      levels.push({
        concurrency,
        measurements: {
          mongo: aggregateBursts(bursts.mongo),
          postgres: aggregateBursts(bursts.postgres)
        }
      });
    }

    report = {
      scope: 'loopback-only API adapter for the existing GET /api/tasks query and response shape',
      generatedAt: new Date().toISOString(),
      runtime: {
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
        logicalCpuCount: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        totalMemoryBytes: os.totalmem()
      },
      dataset: {
        rows: settings.rowCount,
        seed: settings.seed,
        asOf: settings.asOf.toISOString(),
        canonicalDatasetSha256: await hashFile(DATASET_PATH),
        temporaryApiFixtureRows: API_FIXTURE_ROWS,
        testUser: API_FIXTURE_USER,
        returnedRowsPerRequest: probes.mongo.taskCount,
        mongoResponseBytes: probes.mongo.responseBytes,
        postgresResponseBytes: probes.postgres.responseBytes,
        semanticSha256: probes.mongo.digest
      },
      methodology: {
        connectionPoolSizePerDatabase: 20,
        warmupRequestsPerDatabase: 1,
        measuredBurstsPerConcurrency: BURSTS_PER_CONCURRENCY,
        requestsPerBurst: 'equal to configured concurrency',
        backendOrder: 'The first backend alternates between MongoDB and PostgreSQL across bursts at each concurrency level',
        auth: 'Clerk is bypassed only in this loopback-only harness; production routes are unchanged',
        databaseTiming: 'ORM query-call round trip; includes driver transfer and decoding, excludes JSON serialization and HTTP response transfer',
        apiTiming: 'client wall time from HTTP request start through complete response body',
        resultOrder: 'dueDate ascending; result equivalence digest ignores MongoDB __v and ordering among equal due dates'
      },
      levels
    };
  } finally {
    let shutdownError;
    for (const server of Object.values(servers).reverse()) {
      try {
        await stopServer(server);
      } catch (error) {
        shutdownError = shutdownError ?? error;
      }
    }
    if (cleanupFixture) {
      try {
        await cleanupFixture();
      } catch (error) {
        shutdownError = shutdownError ?? error;
      }
    }
    if (shutdownError) throw shutdownError;
  }

  if (report) {
    await mkdir(RESULTS_DIRECTORY, { recursive: true });
    const filePath = path.join(RESULTS_DIRECTORY, `api-load-${Date.now()}.json`);
    await writeFile(filePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`Report saved: ${filePath}`);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
