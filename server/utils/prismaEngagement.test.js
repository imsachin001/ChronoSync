import { jest } from '@jest/globals';
import { updateStatsOnTaskComplete, updateStatsOnTaskDelete } from './prismaEngagement.js';

describe('Prisma engagement persistence', () => {
  test('updates only the owner stats and serializes JSON daily/category values', async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const stats = {
      totalTasksCompleted: 2,
      dailyStats: [{ date: today.toISOString(), tasksAssigned: 3, tasksCompleted: 1, categoryStats: {} }],
      categoryCompletions: { Work: 1 }
    };
    const db = {
      userStats: {
        upsert: jest.fn().mockResolvedValue(stats),
        update: jest.fn().mockResolvedValue({})
      }
    };

    await updateStatsOnTaskComplete('clerk-user-1', { category: 'Work' }, true, db);

    expect(db.userStats.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { user: 'clerk-user-1' },
      create: { user: 'clerk-user-1' }
    }));
    expect(db.userStats.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { user: 'clerk-user-1' },
      data: expect.objectContaining({
        totalTasksCompleted: 3,
        categoryCompletions: { Work: 2 }
      })
    }));
    expect(db.userStats.update.mock.calls[0][0].data.dailyStats[0].tasksCompleted).toBe(2);
  });

  test('recalculates overdue counts excluding the task being deleted', async () => {
    const db = {
      task: { count: jest.fn().mockResolvedValue(4) },
      userStats: {
        upsert: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({})
      }
    };

    await updateStatsOnTaskDelete('clerk-user-2', { id: 'task-1' }, db);

    expect(db.task.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ user: 'clerk-user-2', id: { not: 'task-1' } })
    }));
    expect(db.userStats.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { user: 'clerk-user-2' },
      data: expect.objectContaining({ totalTasksOverdue: 4 })
    }));
  });
});
