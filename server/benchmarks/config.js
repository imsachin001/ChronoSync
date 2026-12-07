import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const benchmarkDirectory = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.join(benchmarkDirectory, '.env.benchmark') });

export const DATASET_PATH = path.join(benchmarkDirectory, 'data', 'tasks.jsonl');
export const RESULTS_DIRECTORY = path.join(benchmarkDirectory, 'results');
export const BENCHMARK_DATABASE = 'chronosync_benchmark';

function databaseNameFromUrl(value, protocol, variableName) {
  if (!value) {
    throw new Error(`${variableName} must be set in benchmarks/.env.benchmark`);
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variableName} must be a valid ${protocol} URL`);
  }

  const allowedProtocols = protocol === 'mongodb' ? ['mongodb:'] : ['postgresql:'];
  if (!allowedProtocols.includes(url.protocol)) {
    throw new Error(`${variableName} must use ${protocol}`);
  }

  const expectedPort = protocol === 'mongodb' ? '27018' : '5433';
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || url.port !== expectedPort) {
    throw new Error(`${variableName} must target the local benchmark service on port ${expectedPort}`);
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, '').split('/')[0]);
  if (databaseName !== BENCHMARK_DATABASE) {
    throw new Error(`${variableName} must target the isolated ${BENCHMARK_DATABASE} database`);
  }

  return value;
}

export function getMongoBenchmarkUri() {
  return databaseNameFromUrl(process.env.MONGO_BENCHMARK_URI, 'mongodb', 'MONGO_BENCHMARK_URI');
}

export function getPostgresBenchmarkUrl() {
  return databaseNameFromUrl(process.env.POSTGRES_BENCHMARK_URL, 'postgresql', 'POSTGRES_BENCHMARK_URL');
}

function positiveInteger(value, name, fallback) {
  const parsed = Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

export function getBenchmarkSettings() {
  const asOf = new Date(process.env.BENCHMARK_AS_OF ?? '2026-12-01T00:00:00.000Z');
  if (Number.isNaN(asOf.getTime())) {
    throw new Error('BENCHMARK_AS_OF must be a valid ISO date');
  }

  const settings = {
    seed: positiveInteger(process.env.BENCHMARK_SEED, 'BENCHMARK_SEED', 20261206),
    rowCount: positiveInteger(process.env.BENCHMARK_ROWS, 'BENCHMARK_ROWS', 100000),
    asOf,
    warmup: positiveInteger(process.env.BENCHMARK_WARMUP, 'BENCHMARK_WARMUP', 10),
    iterations: positiveInteger(process.env.BENCHMARK_ITERATIONS, 'BENCHMARK_ITERATIONS', 100)
  };
  if (settings.rowCount > 100000) {
    throw new Error('BENCHMARK_ROWS cannot exceed 100000');
  }
  return settings;
}

export function parseTaskDates(task) {
  return {
    ...task,
    dueDate: new Date(task.dueDate),
    completedAt: task.completedAt ? new Date(task.completedAt) : null,
    lastNotificationSent: task.lastNotificationSent ? new Date(task.lastNotificationSent) : null,
    createdAt: new Date(task.createdAt),
    updatedAt: new Date(task.updatedAt)
  };
}
