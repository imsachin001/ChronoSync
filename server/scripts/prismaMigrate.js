import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLocalAppDatabaseUrl } from '../utils/postgresAppConfig.js';

const action = process.argv[2];
if (!['dev', 'deploy'].includes(action)) {
  throw new Error('Use db:migrate:dev or db:migrate:deploy');
}

getLocalAppDatabaseUrl();

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prismaCli = path.join(serverDirectory, 'node_modules', 'prisma', 'build', 'index.js');
const result = spawnSync(process.execPath, [
  prismaCli,
  'migrate',
  action === 'dev' ? 'dev' : 'deploy',
  ...(action === 'dev' ? ['--name', 'app_initial_schema'] : []),
  '--schema',
  path.join(serverDirectory, 'prisma', 'schema.prisma')
], {
  cwd: serverDirectory,
  env: process.env,
  stdio: 'inherit'
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
