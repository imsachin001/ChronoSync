const SUPPORT_TABLES = [
  'users',
  'user_stats',
  'productivity_scores',
  'completion_streaks',
  'completion_times',
  'badges'
];

const CREATE_STATEMENTS = [
  `CREATE TABLE "users" (
    "id" VARCHAR(255) NOT NULL,
    "email" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "fullName" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bench_users_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE TABLE "user_stats" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "totalTasksAssigned" INTEGER NOT NULL DEFAULT 0,
    "totalTasksCompleted" INTEGER NOT NULL DEFAULT 0,
    "totalTasksOverdue" INTEGER NOT NULL DEFAULT 0,
    "dailyStats" JSONB NOT NULL DEFAULT '[]',
    "categoryCompletions" JSONB NOT NULL DEFAULT '{}',
    "lastUpdated" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bench_user_stats_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bench_user_stats_user_id_key" UNIQUE ("user_id"),
    CONSTRAINT "bench_user_stats_owner_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
  )`,
  `CREATE TABLE "productivity_scores" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "weekStart" TIMESTAMPTZ(3) NOT NULL,
    "weekEnd" TIMESTAMPTZ(3) NOT NULL,
    "dailyScores" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bench_productivity_scores_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bench_productivity_user_week_key" UNIQUE ("user_id", "weekStart"),
    CONSTRAINT "bench_productivity_owner_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
  )`,
  `CREATE TABLE "completion_streaks" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "currentStreak" INTEGER NOT NULL DEFAULT 0,
    "longestStreak" INTEGER NOT NULL DEFAULT 0,
    "lastCompletedDate" TIMESTAMPTZ(3),
    "completedDates" TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bench_completion_streaks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bench_completion_streaks_user_key" UNIQUE ("user_id"),
    CONSTRAINT "bench_completion_streaks_owner_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
  )`,
  `CREATE TABLE "completion_times" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "task_id" CHAR(24),
    "taskTitle" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3) NOT NULL,
    "completionTimeHours" DOUBLE PRECISION NOT NULL,
    "recordCreatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bench_completion_times_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bench_completion_times_user_task_key" UNIQUE ("user_id", "task_id"),
    CONSTRAINT "bench_completion_times_owner_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
    CONSTRAINT "bench_completion_times_task_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL
  )`,
  `CREATE INDEX "bench_completion_times_user_completedAt_idx"
    ON "completion_times"("user_id", "completedAt")`,
  `CREATE TABLE "badges" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "taskCompletionBadge" JSONB NOT NULL,
    "streakBadge" JSONB NOT NULL,
    "totalTasksCompleted" INTEGER NOT NULL DEFAULT 0,
    "currentStreak" INTEGER NOT NULL DEFAULT 0,
    "badgesEarned" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bench_badges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bench_badges_user_key" UNIQUE ("user_id"),
    CONSTRAINT "bench_badges_owner_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
  )`
];

export async function createWriteSupportSchema(prisma) {
  const existingTables = await prisma.$queryRaw`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = current_schema()
  `;
  const existingSupportTables = existingTables
    .map(row => row.table_name)
    .filter(table => SUPPORT_TABLES.includes(table));
  if (existingSupportTables.length) {
    throw new Error(
      `Refusing to overwrite existing benchmark write tables: ${existingSupportTables.join(', ')}`
    );
  }

  try {
    for (const statement of CREATE_STATEMENTS) {
      await prisma.$executeRawUnsafe(statement);
    }
  } catch (error) {
    await dropWriteSupportSchema(prisma);
    throw error;
  }
}

export async function dropWriteSupportSchema(prisma) {
  for (const table of [...SUPPORT_TABLES].reverse()) {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${table}"`);
  }
}

export const writeSupportTables = SUPPORT_TABLES;
