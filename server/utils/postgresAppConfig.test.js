import { configureRuntimeDatabase } from './postgresAppConfig.js';

test('production maps a hosted DATABASE_URL to the Prisma schema variable', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: 'postgres://db.example/app' };
  configureRuntimeDatabase(env);
  expect(env.POSTGRES_APP_URL).toBe(env.DATABASE_URL);
});

test('the application database takes precedence', () => {
  const env = {
    NODE_ENV: 'production',
    POSTGRES_APP_URL: 'postgresql://db.example/app',
    DATABASE_URL: 'postgresql://db.example/other'
  };
  expect(configureRuntimeDatabase(env)).toBe('postgresql://db.example/app');
});

test.each([undefined, 'invalid', 'mongodb://db.example/app'])('rejects invalid production databases', DATABASE_URL => {
  expect(() => configureRuntimeDatabase({ NODE_ENV: 'production', DATABASE_URL })).toThrow(/PostgreSQL/);
});
