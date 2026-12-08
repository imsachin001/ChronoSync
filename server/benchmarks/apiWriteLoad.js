import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { DATASET_PATH, RESULTS_DIRECTORY, getBenchmarkSettings } from './config.js';
import { readTaskBatches } from './readDataset.js';

const BENCHMARK_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(BENCHMARK_DIR, 'apiWriteServer.js');
const SERVER_PORTS = { mongo: 43173, postgres: 43174 };
const DEFAULT_LEVELS = [100, 500, 1000];
const DEFAULT_BURSTS = 3;
const REQUEST_TIMEOUT_MS = 180000;
const DATABASES = ['mongo', 'postgres'];
const OPERATIONS = ['create', 'complete'];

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

function formatLocalDate(value) {
  const date = new Date(value);
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function createRequestBody(task) {
  return {
    title: task.title,
    description: task.description,
    dueDate: formatLocalDate(task.dueDate),
    dueTime: task.dueTime,
    priority: task.priority,
    tags: task.tags,
    estimatedTime: task.estimatedTime,
    category: task.category
  };
}

function request(port, { method = 'GET', pathname, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const chunks = [];
    const bodyText = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method,
      agent: false,
      headers: {
        Accept: 'application/json',
        ...(bodyText === undefined ? {} : {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyText)
        }),
        ...headers
      }
    }, res => {
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        let responseBody;
        try {
          responseBody = bodyText ? JSON.parse(bodyText) : null;
        } catch {
          responseBody = bodyText;
        }
        const workflowTime = Number(res.headers['x-benchmark-db-workflow-ms']);
        resolve({
          statusCode: res.statusCode ?? 0,
          latencyMilliseconds: performance.now() - startedAt,
          workflowMilliseconds: Number.isFinite(workflowTime) ? workflowTime : null,
          errorCode: res.headers['x-benchmark-error-code'] ?? null,
          body: responseBody
        });
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('request timed out')));
    req.once('error', reject);
    if (bodyText !== undefined) req.write(bodyText);
    req.end();
  });
}

async function waitForServer(child, port) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Write benchmark server exited with code ${child.exitCode}`);
    }
    try {
      const result = await request(port, { pathname: '/__benchmark/health' });
      if (result.statusCode === 200 && result.body?.database) return;
    } catch {
      await delay(200);
    }
  }
  throw new Error(`Timed out waiting for write benchmark API server on port ${port}`);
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
  try {
    await waitForServer(child, port);
    return { child, port, database };
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return;
  const childExited = new Promise(resolve => {
    if (server.child.exitCode !== null) resolve(true);
    else server.child.once('exit', () => resolve(true));
  });
  server.child.stdin.write('stop\n');
  const exited = await Promise.race([
    childExited,
    delay(15000).then(() => false)
  ]);
  if (!exited) {
    server.child.kill();
    throw new Error(`${server.database} write benchmark server did not stop cleanly`);
  }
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

async function setupFixtures(server, operation, runId, count) {
  const result = await request(server.port, {
    method: 'POST',
    pathname: '/__benchmark/fixtures',
    body: { operation, runId, count }
  });
  if (result.statusCode !== 200 || result.body?.users?.length !== count) {
    throw new Error(`${server.database} fixture setup failed: HTTP ${result.statusCode}`);
  }
  return result.body;
}

async function verifyFixtures(server, operation, runId, count) {
  const result = await request(server.port, {
    pathname: `/__benchmark/verify/${operation}/${runId}/${count}`
  });
  if (result.statusCode !== 200) {
    throw new Error(
      `${server.database} ${operation} side-effect verification failed: ` +
      `HTTP ${result.statusCode}; ${JSON.stringify(result.body)}`
    );
  }
  return result.body;
}

async function cleanupFixtures(server, runId) {
  const result = await request(server.port, {
    method: 'DELETE',
    pathname: `/__benchmark/fixtures/${runId}`
  });
  const remaining = result.body?.remaining;
  if (result.statusCode !== 200 ||
      result.body?.cleaned !== true ||
      !remaining ||
      Object.keys(remaining).length === 0 ||
      Object.values(remaining).some(value => value !== 0)) {
    throw new Error(`${server.database} fixture cleanup failed: HTTP ${result.statusCode}`);
  }
}

function requestIsValid(operation, response) {
  if (operation === 'create') {
    return response.statusCode === 201 &&
      response.body &&
      typeof response.body._id === 'string' &&
      typeof response.body.title === 'string';
  }
  return response.statusCode === 200 &&
    response.body?.task?.completed === true &&
    response.body?.task?.completedAt != null;
}

function dateTimeFromBody(body) {
  const [year, month, day] = body.dueDate.split('-').map(Number);
  const [hours, minutes] = body.dueTime.split(':').map(Number);
  return new Date(year, month - 1, day, hours, minutes).toISOString();
}

function requestSemantic(operation, response) {
  const task = operation === 'create' ? response.body : response.body.task;
  return {
    title: task.title,
    description: task.description ?? null,
    dueDate: new Date(task.dueDate).toISOString(),
    dueTime: task.dueTime,
    priority: task.priority,
    category: task.category,
    tags: task.tags ?? [],
    estimatedTime: task.estimatedTime ?? null,
    completed: task.completed,
    completedAtPresent: task.completedAt != null,
    user: task.user
  };
}

async function runBurst(server, operation, fixture, sourceTasks) {
  const startedAt = performance.now();
  const results = await Promise.allSettled(fixture.users.map((userId, index) => {
    if (operation === 'create') {
      return request(server.port, {
        method: 'POST',
        pathname: '/api/tasks',
        headers: { 'X-Benchmark-User': userId },
        body: createRequestBody(sourceTasks[index])
      });
    }
    return request(server.port, {
      method: 'PATCH',
      pathname: `/api/tasks/${encodeURIComponent(fixture.taskIds[index])}/toggle`,
      headers: { 'X-Benchmark-User': userId }
    });
  }));
  const durationMilliseconds = performance.now() - startedAt;
  const latencies = [];
  const workflowTimes = [];
  const errors = [];
  const errorCodeCounts = {};
  const semantics = [];
  const countErrorCode = code => {
    errorCodeCounts[code] = (errorCodeCounts[code] ?? 0) + 1;
  };
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result.status === 'rejected') {
      errors.push(result.reason.message);
      countErrorCode('REQUEST_ERROR');
      continue;
    }
    const response = result.value;
    let isValid = requestIsValid(operation, response);
    if (isValid && operation === 'create') {
      const actual = response.body;
      const expected = createRequestBody(sourceTasks[index]);
      isValid =
        actual.user === fixture.users[index] &&
        actual.title === expected.title &&
        (actual.description ?? null) === (expected.description ?? null) &&
        new Date(actual.dueDate).toISOString() === dateTimeFromBody(expected) &&
        actual.dueTime === expected.dueTime &&
        actual.priority === (expected.priority ?? 'medium') &&
        actual.category === expected.category &&
        JSON.stringify(actual.tags ?? []) === JSON.stringify(expected.tags ?? []) &&
        (actual.estimatedTime ?? null) === (expected.estimatedTime ?? null);
    } else if (isValid) {
      const task = response.body.task;
      isValid =
        task.user === fixture.users[index] &&
        task.title === sourceTasks[index].title &&
        task.category === sourceTasks[index].category &&
        task.dueTime === sourceTasks[index].dueTime;
    }
    if (!isValid) {
      errors.push(`HTTP ${response.statusCode}: ${JSON.stringify(response.body).slice(0, 180)}`);
      countErrorCode(response.errorCode ??
        (response.statusCode < 200 || response.statusCode >= 300
          ? `HTTP_${response.statusCode}`
          : 'SEMANTIC_MISMATCH'));
      continue;
    }
    latencies.push(response.latencyMilliseconds);
    semantics.push(requestSemantic(operation, response));
    if (response.workflowMilliseconds === null) {
      errors.push('Successful response did not include database workflow timing');
      countErrorCode('MISSING_WORKFLOW_HEADER');
    } else {
      workflowTimes.push(response.workflowMilliseconds);
    }
  }

  return {
    concurrency: fixture.users.length,
    requests: fixture.users.length,
    durationMilliseconds,
    throughputRequestsPerSecond: fixture.users.length / (durationMilliseconds / 1000),
    successfulResponseCount: latencies.length,
    successfulRequestsPerSecond: latencies.length / (durationMilliseconds / 1000),
    workflowSampleCount: workflowTimes.length,
    errorCount: errors.length,
    errorRatePercent: errors.length / fixture.users.length * 100,
    errorCodeCounts,
    errors: errors.slice(0, 10),
    apiLatencyMilliseconds: summarize(latencies),
    ormBusinessWorkflowMilliseconds: summarize(workflowTimes),
    semanticSha256: createHash('sha256').update(JSON.stringify(semantics)).digest('hex'),
    apiLatencySamples: latencies,
    workflowTimeSamples: workflowTimes
  };
}

function aggregateBursts(bursts) {
  const apiLatencySamples = bursts.flatMap(burst => burst.apiLatencySamples);
  const workflowTimeSamples = bursts.flatMap(burst => burst.workflowTimeSamples);
  const requests = bursts.reduce((total, burst) => total + burst.requests, 0);
  const successfulResponseCount = bursts.reduce((total, burst) => total + burst.successfulResponseCount, 0);
  const workflowSampleCount = bursts.reduce((total, burst) => total + burst.workflowSampleCount, 0);
  const durationMilliseconds = bursts.reduce((total, burst) => total + burst.durationMilliseconds, 0);
  const errorCount = bursts.reduce((total, burst) => total + burst.errorCount, 0);
  const errorCodeCounts = {};
  for (const burst of bursts) {
    for (const [code, count] of Object.entries(burst.errorCodeCounts)) {
      errorCodeCounts[code] = (errorCodeCounts[code] ?? 0) + count;
    }
  }
  return {
    concurrency: bursts[0].concurrency,
    bursts: bursts.map(({
      apiLatencySamples: _apiLatencySamples,
      workflowTimeSamples: _workflowTimeSamples,
      ...burst
    }) => burst),
    requests,
    successfulResponseCount,
    successfulRequestsPerSecond: successfulResponseCount / (durationMilliseconds / 1000),
    workflowSampleCount,
    durationMilliseconds,
    throughputRequestsPerSecond: requests / (durationMilliseconds / 1000),
    errorCount,
    errorRatePercent: errorCount / requests * 100,
    errorCodeCounts,
    apiLatencyMilliseconds: summarize(apiLatencySamples),
    ormBusinessWorkflowMilliseconds: summarize(workflowTimeSamples)
  };
}

async function warmupOperation(servers, operation, activeFixtures) {
  const runId = randomBytes(6).toString('hex');
  const sourceTasks = [];
  for await (const batch of readTaskBatches(1)) sourceTasks.push(...batch);
  const fixtures = {};
  const setupOrder = operation === 'create' ? ['mongo', 'postgres'] : ['postgres', 'mongo'];
  for (const database of setupOrder) {
    activeFixtures.push({ database, runId });
    fixtures[database] = await setupFixtures(servers[database], operation, runId, 1);
  }
  const results = {};
  const requestOrder = operation === 'create' ? ['mongo', 'postgres'] : ['postgres', 'mongo'];
  for (const database of requestOrder) {
    results[database] = await runBurst(servers[database], operation, fixtures[database], sourceTasks);
  }
  const verification = {};
  for (const database of DATABASES) {
    verification[database] = await verifyFixtures(servers[database], operation, runId, 1);
  }
  for (const database of DATABASES) {
    await cleanupFixtures(servers[database], runId);
    const activeIndex = activeFixtures.findIndex(item =>
      item.database === database && item.runId === runId
    );
    if (activeIndex >= 0) activeFixtures.splice(activeIndex, 1);
  }
  return {
    responseSemanticEquivalent: results.mongo.errorCount === 0 &&
      results.postgres.errorCount === 0 &&
      results.mongo.semanticSha256 === results.postgres.semanticSha256,
    requestErrors: {
      mongo: results.mongo.errorCount,
      postgres: results.postgres.errorCount
    },
    sideEffects: verification
  };
}

async function run() {
  const settings = getBenchmarkSettings();
  const smoke = process.argv.includes('--smoke');
  const levels = smoke ? [2] : DEFAULT_LEVELS;
  const burstsPerConcurrency = smoke ? 1 : DEFAULT_BURSTS;
  const servers = {};
  const activeFixtures = [];
  const measurements = [];
  const warmupVerification = {};
  let shutdownError;
  let baselineTaskRows;

  try {
    for (const database of DATABASES) servers[database] = await startServer(database);
    baselineTaskRows = {};
    for (const database of DATABASES) {
      const health = await request(servers[database].port, { pathname: '/__benchmark/health' });
      if (health.statusCode !== 200 || health.body?.baselineTaskRows !== settings.rowCount) {
        throw new Error(`${database} did not start with the expected canonical task dataset`);
      }
      baselineTaskRows[database] = health.body.baselineTaskRows;
    }

    for (const operation of OPERATIONS) {
      warmupVerification[operation] = await warmupOperation(servers, operation, activeFixtures);
      for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
        const concurrency = levels[levelIndex];
        const bursts = { mongo: [], postgres: [] };
        const sideEffectVerification = { mongo: [], postgres: [] };
        const responseSemanticEquivalent = [];
        for (let burstIndex = 0; burstIndex < burstsPerConcurrency; burstIndex += 1) {
          const runId = randomBytes(6).toString('hex');
          const sourceTasks = [];
          for await (const batch of readTaskBatches(concurrency)) sourceTasks.push(...batch);
          const fixtures = {};
          const setupOrder = (levelIndex + burstIndex) % 2 === 0
            ? ['mongo', 'postgres']
            : ['postgres', 'mongo'];
          for (const database of setupOrder) {
            activeFixtures.push({ database, runId });
            fixtures[database] = await setupFixtures(
              servers[database],
              operation,
              runId,
              concurrency
            );
          }

          const requestOrder = (levelIndex + burstIndex) % 2 === 0
            ? ['mongo', 'postgres']
            : ['postgres', 'mongo'];
          for (const database of requestOrder) {
            const result = await runBurst(
              servers[database],
              operation,
              fixtures[database],
              sourceTasks
            );
            bursts[database].push(result);
            console.log(`${database} ${operation} concurrency=${concurrency} burst=${burstIndex + 1}: ` +
              `api avg=${result.apiLatencyMilliseconds?.average?.toFixed(2) ?? 'n/a'}ms, ` +
              `workflow avg=${result.ormBusinessWorkflowMilliseconds?.average?.toFixed(2) ?? 'n/a'}ms, ` +
              `errors=${result.errorCount}/${result.requests}`);
          }

          for (const database of DATABASES) {
            sideEffectVerification[database].push(await verifyFixtures(
              servers[database],
              operation,
              runId,
              concurrency
            ));
          }
          const mongoBurst = bursts.mongo[bursts.mongo.length - 1];
          const postgresBurst = bursts.postgres[bursts.postgres.length - 1];
          responseSemanticEquivalent.push(
            mongoBurst.errorCount === 0 &&
            postgresBurst.errorCount === 0 &&
            mongoBurst.semanticSha256 === postgresBurst.semanticSha256
          );

          for (const database of DATABASES) {
            await cleanupFixtures(servers[database], runId);
            const activeIndex = activeFixtures.findIndex(item =>
              item.database === database && item.runId === runId
            );
            if (activeIndex >= 0) activeFixtures.splice(activeIndex, 1);
          }

        }
        measurements.push({
          operation,
          route: operation === 'create' ? 'POST /api/tasks' : 'PATCH /api/tasks/:id/toggle',
          concurrency,
          responseSemanticEquivalent,
          sideEffectVerification,
          measurements: {
            mongo: aggregateBursts(bursts.mongo),
            postgres: aggregateBursts(bursts.postgres)
          }
        });
      }
    }

    for (const database of DATABASES) {
      const health = await request(servers[database].port, { pathname: '/__benchmark/health' });
      if (health.statusCode !== 200 ||
          health.body?.baselineTaskRows !== baselineTaskRows[database] ||
          health.body?.currentTaskRows !== baselineTaskRows[database]) {
        throw new Error(
          `${database} canonical task count changed: ${JSON.stringify(health.body)}`
        );
      }
    }
  } finally {
    for (const fixture of activeFixtures.reverse()) {
      try {
        await cleanupFixtures(servers[fixture.database], fixture.runId);
      } catch (error) {
        shutdownError = shutdownError ?? error;
      }
    }
    for (const server of Object.values(servers).reverse()) {
      try {
        await stopServer(server);
      } catch (error) {
        shutdownError = shutdownError ?? error;
      }
    }
    if (shutdownError) throw shutdownError;
  }

  const report = {
    scope: 'loopback-only benchmark adapters for real task create and completion workflows',
    generatedAt: new Date().toISOString(),
    smokeTest: smoke,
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
      baselineTaskRows,
      fixtureTaskTemplatesPerBurst: 'first N rows of the canonical dataset, copied to unique test users'
    },
    methodology: {
      connectionPoolSizePerDatabase: 20,
      warmupRequestsPerDatabasePerOperation: 1,
      burstsPerConcurrency,
      concurrencyLevels: levels,
      order: 'MongoDB/PostgreSQL setup and request order alternates by burst',
      auth: 'Clerk is bypassed only in loopback-only benchmark adapters; production routes are unchanged',
      apiLatency: 'Client wall time from HTTP request start through complete response body',
      databaseWorkflowLatency: 'Server-side ORM/business workflow time, including related writes and PostgreSQL transaction commit; not isolated SQL execution time',
      operations: {
        create: 'Task insert plus user statistics and productivity updates',
        complete: 'Toggle existing task plus statistics, productivity, completion streak, badges, and completion-time records'
      },
      warmupSideEffectVerification: warmupVerification,
      behaviorNotes: [
        'The legacy MongoDB productivity helper stores scores in the current week, while the Prisma helper uses the task due-date week. Each backend is seeded in its own corresponding week; per-user weekday totals/completions are checked, but the week bucket is not asserted equivalent for off-week tasks.',
        'The isolated PostgreSQL benchmark tasks.id column is CHAR(24), so the adapter supplies opaque 24-hex IDs instead of Prisma CUID defaults. Production routes/schema were not changed.'
      ],
      datasetIsolation: 'Temporary users/tasks/support tables are created only in the isolated benchmark databases and verified/removed after each burst'
    },
    measurements
  };
  await mkdir(RESULTS_DIRECTORY, { recursive: true });
  const reportName = `api-write-load${smoke ? '-smoke' : ''}-${Date.now()}.json`;
  const reportPath = path.join(RESULTS_DIRECTORY, reportName);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`Report saved: ${reportPath}`);
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
