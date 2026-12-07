const DAY_MS = 24 * 60 * 60 * 1000;
const BENCHMARK_USER = 'bench-user-001';

function findManyCase({ id, description, mongoFilter, mongoSort, prismaWhere, prismaOrderBy }) {
  return {
    id,
    description,
    mongoFilter,
    mongoSort,
    prismaWhere,
    prismaOrderBy,
    runMongo: Task => Task.find(mongoFilter).sort(mongoSort ?? {}).lean().exec(),
    runPostgres: prisma => prisma.task.findMany({
      where: prismaWhere,
      orderBy: prismaOrderBy
    })
  };
}

export function createWorkloads(asOf) {
  const today = new Date(asOf);
  today.setUTCHours(0, 0, 0, 0);
  const nextWeek = new Date(today.getTime() + 7 * DAY_MS);
  const weekAgo = new Date(asOf.getTime() - 7 * DAY_MS);

  const allUserTasks = findManyCase({
    id: 'user-tasks-sorted-by-due-date',
    description: 'All tasks for one user sorted by due date',
    mongoFilter: { user: BENCHMARK_USER },
    mongoSort: { dueDate: 1 },
    prismaWhere: { user: BENCHMARK_USER },
    prismaOrderBy: { dueDate: 'asc' }
  });
  const overdueTasks = findManyCase({
    id: 'overdue-open-tasks',
    description: 'Overdue incomplete tasks for one user',
    mongoFilter: { user: BENCHMARK_USER, dueDate: { $lte: today }, completed: false },
    prismaWhere: { user: BENCHMARK_USER, dueDate: { lte: today }, completed: false }
  });
  const upcomingTasks = findManyCase({
    id: 'upcoming-open-tasks-seven-days',
    description: 'Incomplete tasks due in the next seven days',
    mongoFilter: {
      user: BENCHMARK_USER,
      dueDate: { $gte: today, $lte: nextWeek },
      completed: false
    },
    prismaWhere: {
      user: BENCHMARK_USER,
      dueDate: { gte: today, lte: nextWeek },
      completed: false
    }
  });
  const completedTasks = findManyCase({
    id: 'completed-tasks-sorted-by-completion',
    description: 'Completed tasks sorted by completion date descending',
    mongoFilter: { user: BENCHMARK_USER, completed: true },
    mongoSort: { completedAt: -1 },
    prismaWhere: { user: BENCHMARK_USER, completed: true },
    prismaOrderBy: { completedAt: 'desc' }
  });
  const pendingTasks = findManyCase({
    id: 'pending-tasks-legacy-count-label',
    description: 'Pending task rows (legacy script labels this a count)',
    mongoFilter: { user: BENCHMARK_USER, completed: false },
    prismaWhere: { user: BENCHMARK_USER, completed: false }
  });
  const recentTasks = findManyCase({
    id: 'tasks-created-in-last-week',
    description: 'Tasks created in the last seven days sorted newest first',
    mongoFilter: { user: BENCHMARK_USER, createdAt: { $gte: weekAgo } },
    mongoSort: { createdAt: -1 },
    prismaWhere: { user: BENCHMARK_USER, createdAt: { gte: weekAgo } },
    prismaOrderBy: { createdAt: 'desc' }
  });

  return {
    measure: [allUserTasks, overdueTasks, upcomingTasks, completedTasks, pendingTasks, recentTasks],
    scale: [allUserTasks, overdueTasks, upcomingTasks, completedTasks]
  };
}
