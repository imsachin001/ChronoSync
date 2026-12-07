import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPostgresBenchmarkUrl } from './config.js';

const command = process.argv[2];
if (!['generate', 'db'].includes(command)) {
  throw new Error('Use prisma:generate or prisma:push:benchmark');
}
if (command === 'db' && process.argv[3] !== 'push') {
  throw new Error('Only the guarded Prisma db push command is supported');
}
getPostgresBenchmarkUrl();

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkDirectory = path.dirname(fileURLToPath(import.meta.url));
const prismaCli = path.join(serverDirectory, 'node_modules', 'prisma', 'build', 'index.js');
const prismaArguments = command === 'generate'
  ? ['generate', '--schema', path.join(serverDirectory, 'prisma', 'schema.prisma')]
  : ['db', 'push', '--schema', path.join(serverDirectory, 'prisma', 'schema.prisma')];
const result = spawnSync(process.execPath, [prismaCli, ...prismaArguments], {
  cwd: serverDirectory,
  env: process.env,
  stdio: 'inherit'
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
