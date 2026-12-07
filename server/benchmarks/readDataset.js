import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { DATASET_PATH, parseTaskDates } from './config.js';

export async function* readTaskBatches(rowCount, batchSize = 500) {
  let stream;
  try {
    stream = createReadStream(DATASET_PATH, { encoding: 'utf8' });
  } catch (error) {
    throw new Error(`Unable to open canonical dataset at ${DATASET_PATH}: ${error.message}`);
  }

  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let count = 0;
  let batch = [];

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (count >= rowCount) break;

      const task = parseTaskDates(JSON.parse(line));
      if (!/^[a-f\d]{24}$/i.test(task._id)) {
        throw new Error(`Dataset row ${count + 1} has an invalid Mongo-compatible ID`);
      }

      batch.push(task);
      count += 1;
      if (batch.length === batchSize) {
        yield batch;
        batch = [];
      }
    }

    if (batch.length > 0) yield batch;
    if (count !== rowCount) {
      throw new Error(`Dataset contains ${count} usable rows; ${rowCount} were requested`);
    }
  } finally {
    lines.close();
    stream.destroy();
  }
}

export async function validateTaskDataset(rowCount) {
  let count = 0;
  for await (const batch of readTaskBatches(rowCount)) {
    count += batch.length;
  }
  return count;
}
