import { jest } from '@jest/globals';

const verifyToken = jest.fn();
const upsert = jest.fn();

jest.unstable_mockModule('@clerk/backend', () => ({ verifyToken }));
jest.unstable_mockModule('../config/prisma.js', () => ({
  prisma: { user: { upsert } }
}));

const { clerkAuth } = await import('./clerkAuth.js');

describe('clerkAuth', () => {
  const originalSecretKey = process.env.CLERK_SECRET_KEY;

  afterEach(() => {
    jest.clearAllMocks();
    if (originalSecretKey === undefined) {
      delete process.env.CLERK_SECRET_KEY;
    } else {
      process.env.CLERK_SECRET_KEY = originalSecretKey;
    }
  });

  test('verifies tokens using the configured Clerk secret and initializes the user', async () => {
    process.env.CLERK_SECRET_KEY = 'test-secret';
    verifyToken.mockResolvedValue({ sub: 'user_123', email: 'person@example.test' });
    upsert.mockResolvedValue({});
    const req = { headers: { authorization: 'Bearer test-token' } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    await clerkAuth(req, res, next);

    expect(verifyToken).toHaveBeenCalledWith('test-token', { secretKey: 'test-secret' });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user_123' },
      create: expect.objectContaining({ id: 'user_123', email: 'person@example.test' })
    }));
    expect(req.userId).toBe('user_123');
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});
