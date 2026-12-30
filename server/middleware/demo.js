import { createHash } from 'node:crypto';
import { prisma } from '../config/prisma.js';
import { clerkAuth } from './clerkAuth.js';

const limits = { demoNotes: 3, demoTasks: 5, demoPrompts: 3 };

export async function workspaceAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer demo.')) return clerkAuth(req, res, next);
  if (!/^Bearer demo\.[a-f0-9]{64}$/.test(header)) {
    return res.status(401).json({ message: 'Invalid demo token.' });
  }
  if (req.baseUrl.toLowerCase() === '/api/tasks' && !(
    (req.path === '/' && ['GET', 'POST'].includes(req.method)) ||
    (req.method === 'PATCH' && /^\/[^/]+\/toggle$/.test(req.path)) ||
    (req.method === 'DELETE' && /^\/[^/]+$/.test(req.path))
  )) return res.status(403).json({ message: 'Sign in to access this feature.' });

  // Only the digest goes into user records, logs and queue payloads.
  const id = 'demo_' + createHash('sha256').update(header).digest('hex');
  try {
    req.user = await prisma.user.upsert({ where: { id }, create: { id }, update: {} });
    req.userId = id;
    req.isDemo = true;
    next();
  } catch (error) {
    console.error('[demo] Could not initialize guest workspace', error.code ?? error.name);
    res.status(503).json({ message: 'Demo unavailable. Please try again later.' });
  }
}

export function demoUsage(req, res) {
  if (!req.isDemo) return res.sendStatus(403);
  res.json(Object.fromEntries(Object.entries(limits).map(([key, max]) => [key, max - req.user[key]])));
}

// Conditional increments serialize competing submissions, including across tabs.
export async function reserveDemo(req, db, field) {
  if (!req.isDemo) return true;
  const { count } = await db.user.updateMany({
    where: { id: req.userId, [field]: { lt: limits[field] } },
    data: { [field]: { increment: 1 } }
  });
  return count === 1;
}

export function demoLimit(res) {
  return res.status(429).json({ message: 'Demo limit reached. Sign in to continue.' });
}
