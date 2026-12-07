import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { DATASET_PATH, getBenchmarkSettings } from './config.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const categories = ['work', 'personal', 'health', 'learning', 'home', 'other'];
const priorities = ['low', 'medium', 'high'];
const estimates = ['15m', '30m', '1h', '2h', '4h'];

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTask(index, random, asOf) {
  const createdAt = new Date(asOf.getTime() - Math.floor(random() * 365) * DAY_MS);
  const dueDate = new Date(asOf.getTime() + (Math.floor(random() * 181) - 90) * DAY_MS);
  const completed = random() < 0.3;
  const completedAt = completed
    ? new Date(createdAt.getTime() + Math.floor(random() * (asOf.getTime() - createdAt.getTime() + 1)))
    : null;
  const tagCount = Math.floor(random() * 4);
  const tags = Array.from({ length: tagCount }, () => `tag-${Math.floor(random() * 20) + 1}`);
  const overdueNotificationSent = !completed && dueDate < asOf && random() < 0.5;

  return {
    _id: `000000000000${index.toString(16).padStart(12, '0')}`,
    title: `Benchmark task ${String(index + 1).padStart(6, '0')}`,
    description: `Synthetic ChronoSync task ${index + 1} for database benchmark comparisons.`,
    dueDate: dueDate.toISOString(),
    dueTime: `${String(Math.floor(random() * 24)).padStart(2, '0')}:${String(Math.floor(random() * 60)).padStart(2, '0')}`,
    priority: priorities[Math.floor(random() * priorities.length)],
    category: categories[Math.floor(random() * categories.length)],
    tags,
    estimatedTime: estimates[Math.floor(random() * estimates.length)],
    completed,
    completedAt: completedAt?.toISOString() ?? null,
    user: `bench-user-${String((index % 5) + 1).padStart(3, '0')}`,
    overdueNotificationSent,
    lastNotificationSent: overdueNotificationSent ? asOf.toISOString() : null,
    createdAt: createdAt.toISOString(),
    updatedAt: asOf.toISOString()
  };
}

async function writeDataset(filePath, settings) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  const stream = createWriteStream(temporaryPath, { encoding: 'utf8' });
  const random = seededRandom(settings.seed);

  try {
    for (let index = 0; index < settings.rowCount; index += 1) {
      if (!stream.write(`${JSON.stringify(makeTask(index, random, settings.asOf))}\n`)) {
        await once(stream, 'drain');
      }
    }
    stream.end();
    await once(stream, 'finish');
    await rename(temporaryPath, filePath);
  } catch (error) {
    stream.destroy();
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

const settings = getBenchmarkSettings();
await writeDataset(DATASET_PATH, settings);
console.log(`Generated ${settings.rowCount} deterministic tasks (seed ${settings.seed}) at ${DATASET_PATH}`);
