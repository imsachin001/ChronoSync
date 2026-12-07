-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('low', 'medium', 'high');

-- CreateEnum
CREATE TYPE "ChatMessageType" AS ENUM ('system', 'user', 'ai');

-- CreateEnum
CREATE TYPE "ScheduleJobStatus" AS ENUM ('pending', 'processing', 'completed', 'failed');

-- CreateTable
CREATE TABLE "users" (
    "id" VARCHAR(255) NOT NULL,
    "email" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "fullName" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legacy_accounts" (
    "id" VARCHAR(64) NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" VARCHAR(64) NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "dueDate" TIMESTAMPTZ(3) NOT NULL,
    "dueTime" TEXT NOT NULL,
    "priority" "TaskPriority" NOT NULL DEFAULT 'medium',
    "category" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "estimatedTime" TEXT,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMPTZ(3),
    "user_id" VARCHAR(255) NOT NULL,
    "overdueNotificationSent" BOOLEAN NOT NULL DEFAULT false,
    "lastNotificationSent" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notes" (
    "id" VARCHAR(64) NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "content" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "trashed" BOOLEAN NOT NULL DEFAULT false,
    "reminder" TIMESTAMPTZ(3),
    "reminderNotificationSent" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,

    CONSTRAINT "notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chats" (
    "id" VARCHAR(64) NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Untitled Chat',
    "user_id" VARCHAR(255) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "chats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" VARCHAR(64) NOT NULL,
    "chatId" VARCHAR(64) NOT NULL,
    "position" INTEGER NOT NULL,
    "type" "ChatMessageType" NOT NULL,
    "content" TEXT NOT NULL,
    "timestamp" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_jobs" (
    "id" VARCHAR(64) NOT NULL,
    "bullJobId" VARCHAR(255) NOT NULL,
    "userId" VARCHAR(255) NOT NULL,
    "prompt" TEXT,
    "status" "ScheduleJobStatus" NOT NULL DEFAULT 'pending',
    "response" TEXT,
    "source" TEXT,
    "model" TEXT,
    "errorMessage" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL DEFAULT (now() + interval '1 hour'),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "schedule_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_stats" (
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

    CONSTRAINT "user_stats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "productivity_scores" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "weekStart" TIMESTAMPTZ(3) NOT NULL,
    "weekEnd" TIMESTAMPTZ(3) NOT NULL,
    "dailyScores" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "productivity_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "completion_streaks" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "currentStreak" INTEGER NOT NULL DEFAULT 0,
    "longestStreak" INTEGER NOT NULL DEFAULT 0,
    "lastCompletedDate" TIMESTAMPTZ(3),
    "completedDates" TIMESTAMPTZ(3)[] DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "completion_streaks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "completion_times" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "task_id" VARCHAR(64),
    "taskTitle" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3) NOT NULL,
    "completionTimeHours" DOUBLE PRECISION NOT NULL,
    "recordCreatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "completion_times_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "badges" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(255) NOT NULL,
    "taskCompletionBadge" JSONB NOT NULL,
    "streakBadge" JSONB NOT NULL,
    "totalTasksCompleted" INTEGER NOT NULL DEFAULT 0,
    "currentStreak" INTEGER NOT NULL DEFAULT 0,
    "badgesEarned" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "badges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "legacy_accounts_email_key" ON "legacy_accounts"("email");

-- CreateIndex
CREATE INDEX "tasks_user_id_dueDate_idx" ON "tasks"("user_id", "dueDate");

-- CreateIndex
CREATE INDEX "tasks_user_id_dueDate_completed_idx" ON "tasks"("user_id", "dueDate", "completed");

-- CreateIndex
CREATE INDEX "tasks_user_id_completed_completedAt_idx" ON "tasks"("user_id", "completed", "completedAt");

-- CreateIndex
CREATE INDEX "tasks_user_id_completed_createdAt_idx" ON "tasks"("user_id", "completed", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "tasks_user_id_idx" ON "tasks"("user_id");

-- CreateIndex
CREATE INDEX "tasks_user_id_overdueNotificationSent_dueDate_idx" ON "tasks"("user_id", "overdueNotificationSent", "dueDate");

-- CreateIndex
CREATE INDEX "notes_user_id_updatedAt_idx" ON "notes"("user_id", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "notes_reminder_reminderNotificationSent_trashed_idx" ON "notes"("reminder", "reminderNotificationSent", "trashed");

-- CreateIndex
CREATE INDEX "chats_user_id_createdAt_idx" ON "chats"("user_id", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "chat_messages_chatId_position_key" ON "chat_messages"("chatId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_jobs_bullJobId_key" ON "schedule_jobs"("bullJobId");

-- CreateIndex
CREATE INDEX "schedule_jobs_userId_createdAt_idx" ON "schedule_jobs"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "schedule_jobs_expiresAt_idx" ON "schedule_jobs"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "user_stats_user_id_key" ON "user_stats"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "productivity_scores_user_id_weekStart_key" ON "productivity_scores"("user_id", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "completion_streaks_user_id_key" ON "completion_streaks"("user_id");

-- CreateIndex
CREATE INDEX "completion_times_user_id_completedAt_idx" ON "completion_times"("user_id", "completedAt");

-- CreateIndex
CREATE UNIQUE INDEX "completion_times_user_id_task_id_key" ON "completion_times"("user_id", "task_id");

-- CreateIndex
CREATE UNIQUE INDEX "badges_user_id_key" ON "badges"("user_id");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notes" ADD CONSTRAINT "notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chats" ADD CONSTRAINT "chats_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_jobs" ADD CONSTRAINT "schedule_jobs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_stats" ADD CONSTRAINT "user_stats_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "productivity_scores" ADD CONSTRAINT "productivity_scores_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "completion_streaks" ADD CONSTRAINT "completion_streaks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "completion_times" ADD CONSTRAINT "completion_times_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "completion_times" ADD CONSTRAINT "completion_times_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "badges" ADD CONSTRAINT "badges_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
