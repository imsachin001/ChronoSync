import express from 'express';
import mongoose from 'mongoose';
import { PrismaClient } from '@prisma/client';
import { createInterface } from 'node:readline';
import { stdin } from 'node:process';
import { performance } from 'node:perf_hooks';
import Task from '../models/Task.js';
import { serializeTask } from '../utils/apiSerializers.js';
import {
  getMongoBenchmarkUri,
  getPostgresBenchmarkUrl
} from './config.js';

const BENCHMARK_USER = 'bench-api-user-001';
const POOL_SIZE = 20;

function argument(name) {
  return process.argv.find(value => value.startsWith(`--${name}=`))?.split('=')[1];
}

function withMongoPoolSize(uri) {
  const parsed = new URL(uri);
  parsed.searchParams.set('maxPoolSize', String(POOL_SIZE));
  return parsed.toString();
}

function withPostgresPoolSize(uri) {
  const parsed = new URL(uri);
  parsed.searchParams.set('connection_limit', String(POOL_SIZE));
  return parsed.toString();
}

async function main() {
  const database = argument('database');
  const port = Number(argument('port'));
  if (!['mongo', 'postgres'].includes(database)) {
    throw new Error('--database must be mongo or postgres');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('--port must be a valid TCP port');
  }

  let prisma;
  if (database === 'mongo') {
    await mongoose.connect(withMongoPoolSize(getMongoBenchmarkUri()));
  } else {
    prisma = new PrismaClient({
      datasources: { db: { url: withPostgresPoolSize(getPostgresBenchmarkUrl()) } }
    });
    await prisma.$connect();
  }

  const app = express();
  app.disable('etag');
  app.get('/__benchmark/health', (_req, res) => {
    res.json({ database });
  });
  app.get('/api/tasks', async (_req, res) => {
    const startedAt = performance.now();
    try {
      const tasks = database === 'mongo'
        ? await Task.find({ user: BENCHMARK_USER }).sort({ dueDate: 1 })
        : await prisma.task.findMany({
          where: { user: BENCHMARK_USER },
          orderBy: { dueDate: 'asc' }
        });
      const queryMilliseconds = performance.now() - startedAt;
      res.set('X-Benchmark-DB-Query-Ms', queryMilliseconds.toFixed(3));
      res.set('X-Benchmark-Task-Count', String(tasks.length));
      res.set('Cache-Control', 'no-store');
      res.json(database === 'mongo' ? tasks : tasks.map(serializeTask));
    } catch (error) {
      console.error(`Benchmark ${database} task-list request failed:`, error);
      res.status(500).json({ message: 'Benchmark task-list request failed' });
    }
  });

  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });

  const close = async () => {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    if (prisma) await prisma.$disconnect();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  };

  const input = createInterface({ input: stdin });
  input.on('line', async line => {
    if (line.trim() !== 'stop') return;
    input.close();
    try {
      await close();
      process.exit(0);
    } catch (error) {
      console.error('Benchmark server shutdown failed:', error);
      process.exit(1);
    }
  });

  console.log(`Ready: ${database} API on 127.0.0.1:${port}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
