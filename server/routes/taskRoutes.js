import express from 'express';
import { prisma } from '../config/prisma.js';
import { serializeTask } from '../utils/apiSerializers.js';
import dotenv from 'dotenv';
import { verifyToken } from '@clerk/backend';

import {
  updateStatsOnTaskCreate,
  updateStatsOnTaskComplete,
  updateStatsOnTaskDelete,
  getComprehensiveStats,
  updateProductivityOnTaskCreate,
  updateProductivityOnTaskComplete,
  getProductivityScoreData,
  updateCompletionStreak,
  storeCompletionTime,
  calculateAverageCompletionTime,
  getCompletionStreakData,
  updateBadgeOnTaskComplete,
  getBadgeData,
} from '../utils/prismaEngagement.js';

dotenv.config();

const router = express.Router();

// ✅ Middleware to verify Clerk token
const verifyClerkToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.split(' ')[1];
    
    if (!token) {
      return res.status(401).json({ message: 'No token provided' });
    }

    const CLERK_SECRET_KEY = process.env.CLERK_SECRET_KEY;
    if (!CLERK_SECRET_KEY) {
      console.error('CLERK_SECRET_KEY is not set');
      return res.status(500).json({ message: 'Server configuration error' });
    }

    const payload = await verifyToken(token, {
      secretKey: CLERK_SECRET_KEY,
    });

    req.userId = payload.sub;
    next();
  } catch (error) {
    console.error('Clerk token validation failed:', error);
    res.status(401).json({ message: 'Invalid token' });
  }
};

// Use Clerk auth middleware instead of the old verifyToken
const verifyTokenMiddleware = verifyClerkToken;

// Create a new task
router.post('/', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Received task creation request:', req.body);
    const { title, description, dueDate, dueTime, priority, tags, estimatedTime, category } = req.body;

    if(!title || !dueDate || !dueTime || !category) {
      console.log('Missing required fields:', { title, dueDate, dueTime, category });
      return res.status(400).json({ message: 'Missing required fields' });
    }

    // Combine date and time into a single Date object
    const [year, month, day] = dueDate.split('-');
    const [hours, minutes] = dueTime.split(':');
    const dueDateTime = new Date(year, month - 1, day, hours, minutes);

    console.log('Creating task with data:', {
      title,
      description,
      dueDateTime,
      priority,
      tags,
      estimatedTime,
      category,
      userId: req.userId
    });

    const task = await prisma.$transaction(async transaction => {
      const createdTask = await transaction.task.create({
        data: {
          title,
          description,
          dueDate: dueDateTime,
          dueTime,
          priority,
          tags,
          estimatedTime,
          category,
          user: req.userId
        }
      });
      await updateStatsOnTaskCreate(req.userId, createdTask, transaction);
      await updateProductivityOnTaskCreate(req.userId, createdTask, transaction);
      return createdTask;
    });
    console.log('Task created successfully:', task);
    
    res.status(201).json(serializeTask(task));
  } catch (error) {
    console.error('Error creating task:', error);
    console.error('Error details:', {
      name: error.name,
      message: error.message,
      stack: error.stack
    });
    res.status(500).json({ 
      message: 'Error creating task',
      error: error.message 
    });
  }
});

// Get task statistics for analytics (must come before /:id routes)
router.get('/stats', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Stats endpoint called for user:', req.userId);
    
    // Get comprehensive stats including historical data
    const stats = await getComprehensiveStats(req.userId);
    
    console.log('Comprehensive stats:', stats);
    res.json(stats);
  } catch (error) {
    console.error('Error fetching task stats:', error);
    res.status(500).json({ message: 'Error fetching task statistics' });
  }
});

// Get productivity score data for the current week
router.get('/productivity-score', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Productivity score endpoint called for user:', req.userId);
    
    // Get productivity score data using the new manager
    const productivityData = await getProductivityScoreData(req.userId);
    
    console.log('Productivity score data:', productivityData);
    res.json(productivityData);
  } catch (error) {
    console.error('Error fetching productivity score:', error);
    res.status(500).json({ message: 'Error fetching productivity score data' });
  }
});

// Get average completion time
router.get('/avg-completion-time', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Average completion time endpoint called for user:', req.userId);
    
    const averageTime = await calculateAverageCompletionTime(req.userId);
    
    console.log('Average completion time:', averageTime);
    res.json({ averageTime });
  } catch (error) {
    console.error('Error fetching average completion time:', error);
    res.status(500).json({ message: 'Error fetching average completion time' });
  }
});

// Get completion streak data
router.get('/completion-streak', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Completion streak endpoint called for user:', req.userId);
    
    const streakData = await getCompletionStreakData(req.userId);
    
    console.log('Completion streak data:', streakData);
    res.json(streakData);
  } catch (error) {
    console.error('Error fetching completion streak:', error);
    res.status(500).json({ message: 'Error fetching completion streak data' });
  }
});

// Get week-over-week comparison data
router.get('/week-over-week', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Week-over-week endpoint called for user:', req.userId);
    
    const userStats = await prisma.userStats.findUnique({ where: { user: req.userId } });
    
    if (!userStats) {
      return res.json([
        { week: 'Last Week', tasks: 0 },
        { week: 'This Week', tasks: 0 }
      ]);
    }
    
    // Calculate week boundaries
    const now = new Date();
    const currentWeekStart = new Date(now);
    currentWeekStart.setDate(now.getDate() - now.getDay()); // Start of current week (Sunday)
    currentWeekStart.setHours(0, 0, 0, 0);
    
    const lastWeekStart = new Date(currentWeekStart);
    lastWeekStart.setDate(currentWeekStart.getDate() - 7);
    
    const lastWeekEnd = new Date(currentWeekStart);
    lastWeekEnd.setDate(currentWeekStart.getDate() - 1);
    lastWeekEnd.setHours(23, 59, 59, 999);
    
    const currentWeekEnd = new Date(now);
    currentWeekEnd.setHours(23, 59, 59, 999);
    
    // Calculate last week completed tasks from daily stats
    let lastWeekCompleted = 0;
    if (userStats.dailyStats && userStats.dailyStats.length > 0) {
      lastWeekCompleted = userStats.dailyStats
        .filter(stat => {
          const statDate = new Date(stat.date);
          return statDate >= lastWeekStart && statDate <= lastWeekEnd;
        })
        .reduce((total, stat) => total + stat.tasksCompleted, 0);
    }
    
    // Calculate current week tasks (completed + ongoing)
    let currentWeekTasks = 0;
    
    // Get current week completed tasks from daily stats
    if (userStats.dailyStats && userStats.dailyStats.length > 0) {
      const currentWeekCompleted = userStats.dailyStats
        .filter(stat => {
          const statDate = new Date(stat.date);
          return statDate >= currentWeekStart && statDate <= currentWeekEnd;
        })
        .reduce((total, stat) => total + stat.tasksCompleted, 0);
      
      currentWeekTasks += currentWeekCompleted;
    }
    
    // Get ongoing tasks for current week from active tasks
    const currentWeekOngoing = await prisma.task.count({
      where: {
        user: req.userId,
        completed: false,
        OR: [
          { createdAt: { gte: currentWeekStart, lte: currentWeekEnd } },
          { dueDate: { gte: currentWeekStart, lte: currentWeekEnd } }
        ]
      }
    });
    
    currentWeekTasks += currentWeekOngoing;
    
    const weekData = [
      { week: 'Last Week', tasks: lastWeekCompleted },
      { week: 'This Week', tasks: currentWeekTasks }
    ];
    
    console.log('Week-over-week data:', weekData);
    res.json(weekData);
  } catch (error) {
    console.error('Error fetching week-over-week data:', error);
    res.status(500).json({ message: 'Error fetching week-over-week data' });
  }
});

// Get category completions for pie chart
router.get('/category-completions', verifyTokenMiddleware, async (req, res) => {
  try {
    const userStats = await prisma.userStats.findUnique({ where: { user: req.userId } });
    if (!userStats || !userStats.categoryCompletions) {
      return res.json({});
    }
    // Convert Map to plain object
    res.json(userStats.categoryCompletions ?? {});
  } catch (error) {
    console.error('Error fetching category completions:', error);
    res.status(500).json({ message: 'Error fetching category completions' });
  }
});

// Fix badge progress for existing users (admin endpoint)
router.post('/fix-badges', verifyTokenMiddleware, async (req, res) => {
  try {
    const badge = await getBadgeData(req.userId);
    res.json({ message: 'Badge progress refreshed', badge });
  } catch (error) {
    console.error('Error fixing badge progress:', error);
    res.status(500).json({ message: 'Error fixing badge progress' });
  }
});

// Run category stats migration
router.post('/migrate-category-stats', verifyTokenMiddleware, async (req, res) => {
  try {
    const grouped = await prisma.task.groupBy({
      by: ['category'],
      where: { user: req.userId, completed: true },
      _count: { _all: true }
    });
    const categoryCompletions = Object.fromEntries(grouped.map(item => [item.category, item._count._all]));
    await prisma.userStats.upsert({
      where: { user: req.userId },
      create: { user: req.userId, categoryCompletions },
      update: { categoryCompletions, lastUpdated: new Date() }
    });
    res.json({ message: 'Category stats migration completed' });
  } catch (error) {
    console.error('Error running category stats migration:', error);
    res.status(500).json({ message: 'Error running category stats migration' });
  }
});

// Get productivity insights
router.get('/productivity-insights', verifyTokenMiddleware, async (req, res) => {
  try {
    
    // Get current week boundaries
    const now = new Date();
    const currentWeekStart = new Date(now);
    currentWeekStart.setDate(now.getDate() - now.getDay()); // Start of current week (Sunday)
    currentWeekStart.setHours(0, 0, 0, 0);
    
    const currentWeekEnd = new Date(now);
    currentWeekEnd.setHours(23, 59, 59, 999);
    
    // Get user stats for historical data
    const userStats = await prisma.userStats.findUnique({ where: { user: req.userId } });
    
    // Get completed tasks this week from dailyStats (preserved even if tasks are deleted)
    let completedTasksThisWeek = 0;
    if (userStats && userStats.dailyStats) {
      completedTasksThisWeek = userStats.dailyStats
        .filter(stat => {
          const statDate = new Date(stat.date);
          return statDate >= currentWeekStart && statDate <= currentWeekEnd;
        })
        .reduce((total, stat) => total + stat.tasksCompleted, 0);
    }
    
    // Get total tasks created this week from dailyStats (preserved even if tasks are deleted)
    let totalTasksThisWeek = 0;
    if (userStats && userStats.dailyStats) {
      totalTasksThisWeek = userStats.dailyStats
        .filter(stat => {
          const statDate = new Date(stat.date);
          return statDate >= currentWeekStart && statDate <= currentWeekEnd;
        })
        .reduce((total, stat) => total + stat.tasksAssigned, 0);
    }
    
    // Fallback: If no dailyStats data, use current tasks
    if (totalTasksThisWeek === 0) {
      const allTasks = await prisma.task.findMany({ where: { user: req.userId } });
      const createdThisWeek = allTasks.filter(task => {
        const createdDate = new Date(task.createdAt);
        return createdDate >= currentWeekStart && createdDate <= currentWeekEnd;
      });
      totalTasksThisWeek = createdThisWeek.length;
      
      // For completed tasks, count completed tasks created this week
      completedTasksThisWeek = createdThisWeek.filter(task => task.completed).length;
    }
    
    // Ensure completed tasks never exceeds total tasks (handle data inconsistencies)
    if (completedTasksThisWeek > totalTasksThisWeek) {
      totalTasksThisWeek = completedTasksThisWeek;
    }
    
    // Calculate most productive day from dailyStats
    const dayCounts = {};
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    
    if (userStats && userStats.dailyStats) {
      userStats.dailyStats
        .filter(stat => {
          const statDate = new Date(stat.date);
          return statDate >= currentWeekStart && statDate <= currentWeekEnd;
        })
        .forEach(stat => {
          const dayName = dayNames[new Date(stat.date).getDay()];
          dayCounts[dayName] = (dayCounts[dayName] || 0) + stat.tasksCompleted;
        });
    }
    
    const mostProductiveDay = Object.keys(dayCounts).length > 0 
      ? Object.keys(dayCounts).reduce((a, b) => dayCounts[a] > dayCounts[b] ? a : b)
      : 'No tasks completed this week';
    
    // Calculate most used category from historical data (preserved even when tasks are deleted)
    let mostUsedCategory = 'No tasks created this week';
    let categoryCounts = {};
    
    if (totalTasksThisWeek > 0) {
      // Use historical category data from dailyStats (preserved even when tasks are deleted)
      
      if (userStats && userStats.dailyStats) {
        userStats.dailyStats
          .filter(stat => {
            const statDate = new Date(stat.date);
            return statDate >= currentWeekStart && statDate <= currentWeekEnd;
          })
          .forEach(stat => {
            if (stat.categoryStats) {
              Object.entries(stat.categoryStats ?? {}).forEach(([category, count]) => {
                categoryCounts[category] = (categoryCounts[category] || 0) + count;
              });
            }
          });
      }
      
      // Fallback to current tasks if no historical category data
      if (Object.keys(categoryCounts).length === 0) {
        const allTasks = await prisma.task.findMany({ where: { user: req.userId } });
        const createdThisWeek = allTasks.filter(task => {
          const createdDate = new Date(task.createdAt);
          return createdDate >= currentWeekStart && createdDate <= currentWeekEnd;
        });
        
        createdThisWeek.forEach(task => {
          if (task.category) {
            categoryCounts[task.category] = (categoryCounts[task.category] || 0) + 1;
          }
        });
      }
      
      if (Object.keys(categoryCounts).length > 0) {
        mostUsedCategory = Object.keys(categoryCounts).reduce((a, b) => 
          categoryCounts[a] > categoryCounts[b] ? a : b
        );
      }
    }
    
    // Calculate weekly completion percentage using historical data
    // Cap at 100% to handle any data inconsistencies
    const completionPercentage = totalTasksThisWeek > 0 
      ? Math.min(100, Math.round((completedTasksThisWeek / totalTasksThisWeek) * 100))
      : 0;
    
    const insights = {
      mostProductiveDay,
      mostUsedCategory,
      completionPercentage,
      totalTasksThisWeek,
      completedTasksThisWeek
    };
    
    console.log('Productivity insights:', {
      ...insights,
      debug: {
        dailyStats: userStats?.dailyStats?.filter(stat => {
          const statDate = new Date(stat.date);
          return statDate >= currentWeekStart && statDate <= currentWeekEnd;
        }),
        categoryCounts: Object.keys(categoryCounts).length > 0 ? categoryCounts : 'No categories found',
        currentWeekStart,
        currentWeekEnd,
        totalTasksThisWeek,
        completedTasksThisWeek
      }
    });
    res.json(insights);
  } catch (error) {
    console.error('Error fetching productivity insights:', error);
    res.status(500).json({ message: 'Error fetching productivity insights' });
  }
});

// Get badge data
router.get('/badges', verifyTokenMiddleware, async (req, res) => {
  try {
    console.log('Badge data endpoint called for user:', req.userId);
    
    const badgeData = await getBadgeData(req.userId);
    
    console.log('Badge data:', badgeData);
    res.json(badgeData);
  } catch (error) {
    console.error('Error fetching badge data:', error);
    res.status(500).json({ message: 'Error fetching badge data' });
  }
});

// Get all tasks for the authenticated user
router.get('/', verifyTokenMiddleware, async (req, res) => {
  try {
    const tasks = await prisma.task.findMany({ where: { user: req.userId }, orderBy: { dueDate: 'asc' } });
    res.json(tasks.map(serializeTask));
  } catch (error) {
    console.error('Error fetching tasks:', error);
    res.status(500).json({ message: 'Error fetching tasks' });
  }
});

// Toggle task completion
router.patch('/:id/toggle', verifyTokenMiddleware, async (req, res) => {
  try {
    const task = await prisma.task.findFirst({ where: { id: req.params.id, user: req.userId } });
    
    if (!task) {
      return res.status(404).json({ message: 'Task not found' });
    }

    const wasCompleted = !task.completed;
    let completedAt = task.completedAt;
    let overdueNotificationSent = task.overdueNotificationSent;
    
    // Set completion time when task is completed
    if (wasCompleted) {
      completedAt = new Date();
      // Reset overdue notification flag when task is completed
      overdueNotificationSent = false;
    } else {
      completedAt = null;
    }

    const { updatedTask, streakBadgeResult, newlyEarnedBadge } = await prisma.$transaction(async transaction => {
      const stateChange = await transaction.task.updateMany({
        where: { id: task.id, user: req.userId, completed: task.completed },
        data: { completed: wasCompleted, completedAt, overdueNotificationSent }
      });
      if (!stateChange.count) {
        const conflict = new Error('Task completion state changed concurrently');
        conflict.code = 'TASK_STATE_CONFLICT';
        throw conflict;
      }
      const savedTask = await transaction.task.findUnique({ where: { id: task.id } });
      await updateStatsOnTaskComplete(req.userId, savedTask, wasCompleted, transaction);
      await updateProductivityOnTaskComplete(req.userId, savedTask, wasCompleted, transaction);
      const streakResult = await updateCompletionStreak(req.userId, savedTask, wasCompleted, transaction);
      const { newlyEarnedBadge: taskBadge } = await updateBadgeOnTaskComplete(req.userId, wasCompleted, transaction);
      if (wasCompleted) await storeCompletionTime(req.userId, savedTask, transaction);
      return { updatedTask: savedTask, streakBadgeResult: streakResult, newlyEarnedBadge: taskBadge };
    });
    
    // Return task with badge information if a new badge was earned
    const response = { task: serializeTask(updatedTask) };
    if (newlyEarnedBadge) {
      response.newlyEarnedBadge = newlyEarnedBadge;
    } else if (streakBadgeResult) {
      response.newlyEarnedBadge = streakBadgeResult;
    }
    
    // If both badges were earned, prioritize task badge for notification
    if (newlyEarnedBadge && streakBadgeResult) {
      response.newlyEarnedBadge = newlyEarnedBadge;
      console.log('Both task and streak badges earned, showing task badge notification');
    }
    
    res.json(response);
  } catch (error) {
    console.error('Error toggling task:', error);
    if (error.code === 'TASK_STATE_CONFLICT') {
      return res.status(409).json({ message: 'Task completion state changed; please retry' });
    }
    res.status(500).json({ message: 'Error toggling task' });
  }
});

// Delete a task
router.delete('/:id', verifyTokenMiddleware, async (req, res) => {
  try {
    const task = await prisma.task.findFirst({ where: { id: req.params.id, user: req.userId } });
    
    if (!task) {
      return res.status(404).json({ message: 'Task not found' });
    }

    await prisma.$transaction(async transaction => {
      await updateStatsOnTaskDelete(req.userId, task, transaction);
      await transaction.task.delete({ where: { id: task.id } });
    });

    res.json({ message: 'Task deleted successfully' });
  } catch (error) {
    console.error('Error deleting task:', error);
    res.status(500).json({ message: 'Error deleting task' });
  }
});

export default router; 
