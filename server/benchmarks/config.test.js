import { getMongoBenchmarkUri, getPostgresBenchmarkUrl } from './config.js';

function withEnvironment(name, value, callback) {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    callback();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

describe('benchmark database guards', () => {
  test('accepts only the dedicated local MongoDB endpoint', () => {
    withEnvironment(
      'MONGO_BENCHMARK_URI',
      'mongodb://benchmark:local@127.0.0.1:27018/chronosync_benchmark?authSource=admin',
      () => expect(getMongoBenchmarkUri()).toContain('/chronosync_benchmark')
    );
    withEnvironment(
      'MONGO_BENCHMARK_URI',
      'mongodb://production.example/chronosync_benchmark',
      () => expect(getMongoBenchmarkUri).toThrow(/local benchmark service/)
    );
    withEnvironment(
      'MONGO_BENCHMARK_URI',
      'mongodb://127.0.0.1:27018/chronosyncDB',
      () => expect(getMongoBenchmarkUri).toThrow(/isolated chronosync_benchmark/)
    );
  });

  test('accepts only the dedicated local PostgreSQL endpoint', () => {
    withEnvironment(
      'POSTGRES_BENCHMARK_URL',
      'postgresql://benchmark:local@127.0.0.1:5433/chronosync_benchmark?schema=public',
      () => expect(getPostgresBenchmarkUrl()).toContain('/chronosync_benchmark')
    );
    withEnvironment(
      'POSTGRES_BENCHMARK_URL',
      'postgresql://production.example/chronosync_benchmark',
      () => expect(getPostgresBenchmarkUrl).toThrow(/local benchmark service/)
    );
    withEnvironment(
      'POSTGRES_BENCHMARK_URL',
      'postgresql://127.0.0.1:5433/production',
      () => expect(getPostgresBenchmarkUrl).toThrow(/isolated chronosync_benchmark/)
    );
  });
});
