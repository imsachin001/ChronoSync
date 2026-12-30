import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: path.join(serverDirectory, '.env') });
loadDotenv({ path: path.join(serverDirectory, '.env.postgres') });

// Prisma 6 validates the schema environment variable before applying overrides.
if (process.env.NODE_ENV === 'production' && !process.env.POSTGRES_APP_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_APP_URL = process.env.DATABASE_URL;
}

export default defineConfig({
  schema: path.join(serverDirectory, 'prisma', 'schema.prisma'),
  datasource: {
    url: process.env.POSTGRES_APP_URL
  }
});
