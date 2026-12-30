import { jest } from '@jest/globals';

const upsert = jest.fn(async ({ create }) => create);
jest.unstable_mockModule('../config/prisma.js', () => ({ prisma: { user: { upsert } } }));
const { workspaceAuth, reserveDemo, demoUsage } = await import('./demo.js');

test('demo workspaces are stable and separate, without storing bearer tokens', async () => {
  const identify = async char => {
    const authorization = 'Bearer demo.' + char.repeat(64);
    const req = { headers: { authorization }, baseUrl: '/api/notes' };
    await workspaceAuth(req, {}, jest.fn());
    expect(req.isDemo).toBe(true);
    expect(req.userId).toMatch(/^demo_[a-f0-9]{64}$/);
    expect(req.userId).not.toContain(char.repeat(64));
    return req.userId;
  };
  expect(await identify('a')).toBe(await identify('a'));
  expect(await identify('a')).not.toBe(await identify('b'));
});

test('guest limits are independent and signed-in users bypass them', async () => {
  const user = { id: 'demo_example', demoNotes: 0, demoTasks: 0, demoPrompts: 0 };
  const req = { isDemo: true, userId: user.id, user };
  const db = { user: { updateMany: ({ where, data }) => {
    expect(where.id).toBe(user.id);
    const field = Object.keys(data)[0];
    if (user[field] >= where[field].lt) return { count: 0 };
    user[field] += data[field].increment;
    return { count: 1 };
  } } };
  for (const [field, max] of Object.entries({ demoNotes: 3, demoTasks: 5, demoPrompts: 3 })) {
    for (let i = 0; i < max; i++) expect(await reserveDemo(req, db, field)).toBe(true);
    expect(await reserveDemo(req, db, field)).toBe(false);
    expect(await reserveDemo({}, null, field)).toBe(true);
  }
  const json = jest.fn();
  demoUsage(req, { json });
  expect(json).toHaveBeenCalledWith({ demoNotes: 0, demoTasks: 0, demoPrompts: 0 });
});
