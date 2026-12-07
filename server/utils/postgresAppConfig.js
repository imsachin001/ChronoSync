import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(serverDirectory, '.env') });
dotenv.config({ path: path.join(serverDirectory, '.env.postgres') });

export function getLocalAppDatabaseUrl() {
  const value = process.env.POSTGRES_APP_URL;
  if (!value) {
    throw new Error('POSTGRES_APP_URL must be set in server/.env.postgres');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('POSTGRES_APP_URL must be a valid PostgreSQL URL');
  }

  if (
    url.protocol !== 'postgresql:' ||
    !['127.0.0.1', 'localhost', '::1'].includes(url.hostname) ||
    url.port !== '5433' ||
    decodeURIComponent(url.pathname.replace(/^\/+/, '')) !== 'chronosync_app'
  ) {
    throw new Error('POSTGRES_APP_URL must target the local chronosync_app database on port 5433');
  }

  return value;
}
