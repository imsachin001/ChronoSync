# ChronoSync

**ChronoSync** is a full-stack productivity and task management application that combines smart scheduling, rich note-taking, AI assistance, and analytics into a single cohesive workspace. Built with a modern microservices-ready architecture using BullMQ job queues and Redis for async processing.

---

## Table of Contents

- [Project Overview](#project-overview)
- [System Architecture](#system-architecture)
- [Core Components](#core-components)
- [Tech Stack](#tech-stack)
- [Features](#features)
- [Key Services](#key-services)
- [Database Models](#database-models)
- [Setup & Deployment](#setup--deployment)
- [Performance & Testing](#performance--testing)
- [Live Demo](#live-demo)

---

## Project Overview

ChronoSync helps individuals and teams stay productive by providing a unified platform for managing tasks, writing notes, tracking habits, and analyzing productivity patterns. It leverages Google Gemini AI as a personal scheduling assistant and implements event-driven architecture with BullMQ workers for reliable background job processing.

**Key highlights:**
- 🔐 Secure authentication via Clerk
- 🤖 AI-powered scheduling recommendations using Google Gemini
- 📝 Rich text notes with pin, archive, trash, and reminder support
- 🎮 Gamified productivity with badges, streaks, and completion tracking
- 📊 Real-time analytics with heatmaps, progress charts, and productivity scoring
- 📧 Reliable email notifications via BullMQ job queue
- ⚡ Async background job processing with Redis + BullMQ
- 🏗️ Scalable event-driven architecture

> **Active application database:** PostgreSQL via Prisma. MongoDB/Mongoose model files remain in the repository for rollback and read-only data transfer; the API server and BullMQ worker no longer connect to MongoDB. The PostgreSQL migration must be applied and the one-time transfer run before using existing MongoDB data.

---

## System Architecture

ChronoSync uses a **distributed microservices-ready architecture** with decoupled async processing:

```
┌───────────────────────────────────────────────────────────────────┐
│                          FRONTEND                                 │
│         React (Vite SPA) — port 5173                              │
│  Clerk Auth │ Recharts │ TipTap │ Framer Motion │ Material UI    │
└──────────────────────────────┬──────────────────────────────────┘
                               │ REST API (JSON) + WebSocket
        ┌──────────────────────▼──────────────────────┐
        │         EXPRESS API SERVER                  │
        │        Node.js — port 5000                  │
        │                                              │
        │  ┌─────────────────────────────────────┐   │
        │  │ Route Handlers                      │   │
        │  │ • taskRoutes.js                     │   │
        │  │ • noteRoutes.js                     │   │
        │  │ • chatRoutes.js                     │   │
        │  │ • aiRoutes.js (AI scheduling)       │   │
        │  │ • notificationRoutes.js             │   │
        │  │ • authRoutes.js                     │   │
        │  └─────────────────────────────────────┘   │
        │                 │                           │
        │  ┌──────────────┼──────────────┐           │
        │  │ Core Services & Utilities    │           │
        │  │ • scheduleScoring.js         │           │
        │  │ • notificationScheduler.js   │           │
        │  │ • notificationService.js     │           │
        │  │ • prismaEngagement.js        │           │
        │  │ • notificationScheduler.js   │           │
        │  └──────────────┬───────────────┘           │
        │                 │                           │
        └─────────────────┼─────────────────────────┘
            ┌─────────────┼───────────────────────────────────┐
            │             │                                   │
    ┌───────▼────────┐ ┌──▼────────────────────┐  ┌─────────▼──────────┐
    │  PostgreSQL   │ │ Redis + BullMQ        │  │ Google Gemini API  │
    │   (Prisma)    │ │                       │  │ (gemini-2.5-flash) │
    │                │ │ ┌──────────────────┐ │  │                    │
    │ Relational     │ │ │ Queue: "schedule"│ │  │ AI Recommendations │
    │ models + FKs   │ │ │ Retry Policy:    │ │  │ & Scheduling       │
    │ via Prisma     │ │ │ • 3 attempts     │ │  │                    │
    │                │ │ │ • Exponential    │ │  │ Rate Limit: 15 rpm │
    │                │ │ │   backoff        │ │  └────────────────────┘
    │                │ │ │                  │ │
    │                │ │ └──────────────────┘ │  ┌──────────────────┐
    │                │ │                       │  │   Email Service  │
    └────────────────┘ │                       │  │  (Nodemailer)    │
                       │ ┌──────────────────┐ │  │                  │
                       │ │ Worker Process   │ │  │                  │
                       │ │ scheduleWorker.js│ │  │ Template Driven  │
                       │ │                  │ │  └──────────────────┘
                       │ │ Processes:       │ │
                       │ │ • Job handling   │ │
                       │ │ • Scoring tasks  │ │
                       │ │ • Gemini calls   │ │
                       │ │ • Result storage │ │
                       │ └──────────────────┘ │
                       └──────────────────────┘
```

**Request & Job Flow:**

1. **Synchronous Requests (REST API):**
   - React client authenticates via Clerk and sends API requests
   - Express middleware verifies Clerk token
   - Route handlers process CRUD operations and business logic
   - Results persisted to PostgreSQL via Prisma
   - Immediate response returned to client

2. **Asynchronous Jobs (BullMQ):**
   - API endpoint enqueues job into Redis BullMQ queue
   - Response with `jobId` sent immediately to client
   - Standalone Worker process polls queue
   - Worker processes job (e.g., AI scheduling, email)
   - Result stored in PostgreSQL (e.g., `ScheduleJob` model)
   - Client polls GET endpoint to check job status
   - UI updates when job completes

3. **Background Scheduling (node-cron):**
   - Scheduled tasks run at fixed intervals
   - Notifications sent for overdue tasks, reminders
   - Uses `notificationScheduler.js` and `notificationService.js`

---

## Core Components

### 1. **Express API Server** (`server.js`)
- Main application server on port 5000
- Handles REST API requests
- Initializes BullMQ queue and worker
- Configures CORS for local dev and production
- Connects to PostgreSQL through Prisma and starts Redis/BullMQ services

### 2. **BullMQ Queue System** (`queues/scheduleQueue.js`)
- Single Redis-backed queue named `"schedule"`
- Shared between API (enqueue) and Worker (process)
- **Retry Policy:**
  - Max 3 attempts per job
  - Exponential backoff: 1s → 2s → 4s
  - Keeps last 100 completed & 50 failed jobs

### 3. **Standalone Worker** (`workers/scheduleWorker.js`)
- Separate process that consumes "schedule" queue
- Runs independently: `node workers/scheduleWorker.js` (prod) or `nodemon workers/scheduleWorker.js` (dev)
- Responsibilities:
  - Fetch job payload (userId, taskIds, prompt)
  - Load task records from PostgreSQL
  - Call Gemini AI for scheduling recommendations
  - Store results in the `ScheduleJob` table
  - Handle retries and errors gracefully

### 4. **API Routes** (`routes/`)
- **`taskRoutes.js`** — Create, read, update, delete tasks; trigger scoring & analytics
- **`noteRoutes.js`** — Manage notes (CRUD, archive, trash, reminders)
- **`chatRoutes.js`** — Real-time chat endpoint (chat history, user interactions)
- **`aiRoutes.js`** — Enqueue schedule jobs, check status, get recommendations
- **`notificationRoutes.js`** — Get user notifications, mark as read
- **`authRoutes.js`** — Authentication endpoints with Clerk integration

### 5. **Service Utilities** (`utils/`)
- **`scheduleScoring.js`** — Task priority scoring (urgency + effort)
- **`notificationScheduler.js`** — node-cron scheduler for background jobs
- **`notificationService.js`** — Email template rendering & delivery
- **`prismaEngagement.js`** — Transaction-aware stats, badges, streaks, and SQL-backed analytics
- **`emailTemplates.js`** — HTML email templates

### 6. **Persistence** (`prisma/`)
- **`schema.prisma`** — PostgreSQL tables, foreign keys, unique constraints, and query-pattern indexes
- **`migrations/`** — Checked-in Prisma SQL migrations
- **`models/`** — Retained legacy Mongoose models; not loaded by the active API/worker

### 7. **Middleware** (`middleware/`)
- **`clerkAuth.js`** — Clerk authentication & token verification

### 8. **Configuration** (`config/`)
- **`prisma.js`** — PostgreSQL Prisma client
- **`redis.js`** — Redis connection for BullMQ (supports local, Upstash, Redis Cloud)

---

## Tech Stack

### Frontend
| Technology | Purpose |
|---|---|
| React 19 | Modern UI framework with hooks |
| Vite v6 | Lightning-fast build tool & dev server |
| React Router DOM v7 | Client-side routing & navigation |
| Tailwind CSS v4 | Utility-first CSS styling |
| Material UI (MUI) v7 | Pre-built component library |
| Framer Motion | Smooth animations & transitions |
| Recharts v3 | Interactive analytics charts |
| TipTap v2 | Headless rich text editor |
| Clerk React v5 | User authentication & management |
| Lucide React / React Icons | Icon libraries |

### Backend
| Technology | Purpose |
|---|---|
| Node.js + Express v4 | REST API server & routing |
| Prisma v6 | PostgreSQL ORM, relational schema, and migrations |
| PostgreSQL 16 | Application relational database |
| BullMQ v6 | Redis-backed job queue (RabbitMQ alternative) |
| ioredis v6 | Redis client for BullMQ |
| @google/generative-ai | Gemini AI API integration |
| Clerk Backend SDK | Server-side token verification |
| node-cron v3 | Scheduled background tasks |
| Nodemailer v8 | SMTP email delivery |
| bcryptjs v2 | Password hashing |
| jsonwebtoken v9 | JWT token generation |
| Jest v29 | Testing framework |
| dotenv v16 | Environment variable management |

### Infrastructure
| Technology | Purpose |
|---|---|
| PostgreSQL | Relational application database |
| Redis | In-memory cache & BullMQ message broker |
| Clerk | Identity & access management (IAM) |
| Google Gemini API | AI model for recommendations |
| Nodemailer/SMTP | Email delivery |
| Docker | Containerization (optional) |

---

## Features

### Task Management
- Create, edit, and delete tasks with title, description, priority (low / medium / high), category, tags, due date & time, and estimated duration.
- Mark tasks complete; track completion timestamps for streak calculations.
- Automatic overdue detection with email notifications sent via cron job.

### AI Scheduling Assistant
- Chat with **Google Gemini (gemini-2.5-flash)** about your tasks.
- The AI receives your full task list as context and returns a prioritised, formatted schedule.
- Conversation history is persisted so you can revisit saved AI chats.

### Notes
- Create rich text notes using the TipTap editor.
- Pin important notes to the top, archive unused ones, or move them to trash.
- Add tags for organisation and set date-based reminders with email alerts.

### Analytics
- **Heatmap** visualising daily task completion over time.
- **Productivity score** computed from task volume, priority weighting, and completion rate.
- **Category breakdown** and trend charts powered by Recharts.
- Completion streaks tracked and displayed with a consecutive-days counter.

### Badges & Gamification
- Two badge tracks: **Task Completion** and **Streak**.
- Progressive milestone levels (e.g., Task Initiate → higher ranks) awarded automatically as you hit targets.
- Badge progress is surfaced live in the UI with emoji indicators.

### Email Notifications
- Overdue task alerts dispatched by the background scheduler.
- Note reminder emails sent when a reminder datetime is reached.
- Configurable via SMTP credentials in the server environment.

### Authentication & Protected Routes
- All pages except the landing page, login, and signup are protected by Clerk.
- Session tokens validated server-side on every API call.

### Profile
- View and manage user profile details pulled from Clerk.
- Also your personal profile with achievements and stats.

---

## Database & Benchmarking

The active API and BullMQ worker use **PostgreSQL through Prisma**. The Prisma schema defines owner foreign keys, deletion behavior, uniqueness constraints, and indexes for the application query patterns. MongoDB/Mongoose code remains available for rollback and the one-time read-only import.

The repository also contains isolated MongoDB/PostgreSQL benchmark databases and a deterministic 100K-task dataset. Historical claims of a 107ms-to-47ms application improvement are not supported as a comparable end-to-end result: benchmark timings varied, and the PostgreSQL index trials did not demonstrate a reliable application-latency improvement. See [`server/benchmarks/postgres-investigation.md`](server/benchmarks/postgres-investigation.md) for the recorded query plans and measurements. Do not interpret database execution time as end-to-end API latency.

---

## Installation

### Prerequisites
- Node.js ≥ 18
- Docker Desktop for the isolated local PostgreSQL service
- Redis (local or managed) for BullMQ
- [Clerk](https://clerk.com) account (publishable key + secret key)
- [Google AI Studio](https://aistudio.google.com) API key (Gemini)
- SMTP email credentials (e.g., Gmail App Password)

### 1. Clone the repository

```bash
git clone https://github.com/imsachin001/ChronoSync.git
cd ChronoSync
```

### 2. Set up the server

```bash
cd server
npm install
```

Create `server/.env` with application credentials. `MONGO_URI` is optional and is used only by the one-time read-only import:

```env
PORT=5000

# Clerk
CLERK_SECRET_KEY=sk_test_your_clerk_secret_key

# Redis
REDIS_URL=redis://localhost:6379

# Google Gemini AI
GEMINI_API_KEY=your_gemini_api_key

# Email (SMTP)
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_USER=your_email@gmail.com
EMAIL_PASS=your_app_password
```

Configure PostgreSQL and apply the checked-in migration:

```powershell
Copy-Item .env.postgres.example .env.postgres
Copy-Item benchmarks\.env.benchmark.example benchmarks\.env.benchmark
docker compose --env-file benchmarks\.env.benchmark -f benchmarks\docker-compose.yml up -d postgres-benchmark
docker compose --env-file benchmarks\.env.benchmark -f benchmarks\docker-compose.yml exec postgres-benchmark psql -U chrono_benchmark -d chronosync_benchmark -c "CREATE DATABASE chronosync_app;"
npm run db:migrate:deploy
```

The application database, `chronosync_app`, is separate from `chronosync_benchmark`. To transfer existing records, add the existing MongoDB connection string to `server/.env` as `MONGO_URI` and run `npm run db:transfer:mongo`. The transfer reads MongoDB only and can be safely rerun. Start the server after the database migration and any desired transfer succeed.

### 3. Set up the client

```bash
cd ../client
npm install
```

Create `client/.env`:

```env
VITE_CLERK_PUBLISHABLE_KEY=pk_test_your_clerk_publishable_key
```

### 4. Run the application

In one terminal, start the server:

```bash
cd server
npm run dev
```

In a second terminal, start the client:

```bash
cd client
npm run dev
```

The app will be available at `http://localhost:5173`.

### 5. Set up Redis (for BullMQ)

ChronoSync uses Redis for the BullMQ message queue. You have three options:

**Option A: Local Redis (Development)**
```bash
# On Windows, using WSL2 or Docker:
docker run -d -p 6379:6379 redis:latest

# Or install Redis natively and start the server
redis-server
```

**Option B: Docker Compose**

The repository's `server/benchmarks/docker-compose.yml` runs isolated MongoDB and PostgreSQL benchmark services. Start only the PostgreSQL service for the application; Redis can be run separately with the command above.

**Option C: Cloud Redis (Production)**
- [Redis Cloud](https://redis.com/cloud/) (managed service)
- [Upstash](https://upstash.com) (serverless Redis)
- [AWS ElastiCache](https://aws.amazon.com/elasticache/)

Update `.env`:
```env
REDIS_URL=redis://:your_password@your_host:your_port
```

### 6. Run the Worker Process (optional)

The API starts the BullMQ worker in-process by default. Run it separately only when you have configured the API not to start its worker.

**Optional standalone worker:**

```bash
cd server
npm run dev:worker
```

Or in production:
```bash
node workers/scheduleWorker.js
```

The worker will display:
```
Worker started, listening for jobs on "schedule" queue...
```

> The API starts the worker in-process; only run a separate worker when the API worker is intentionally disabled.

### 7. Docker Deployment

The current app database configuration intentionally accepts only the local Docker PostgreSQL target. Containerized or remote deployment is not supported by this migration; do not deploy the local `.env.postgres` settings. A separate deployment-specific database configuration and migration is required.

---

## Key Services

### AI Scheduling & Gemini Integration

**File:** `utils/scheduleScoring.js`, `routes/aiRoutes.js`, `workers/scheduleWorker.js`

The AI scheduling service uses Google Gemini to intelligently prioritize tasks:

1. **Task Scoring:** Each task is assigned a composite score based on:
   - Priority (high/medium/low)
   - Urgency (overdue/today/tomorrow/week/later)
   - Estimated duration
   - Category urgency

2. **Job Enqueuing (aiRoutes.js):**
   ```javascript
   POST /api/ai/schedule
   {
     taskIds: ["507f1f77bcf86cd799439011", ...],
     prompt: "I have 30 min available, what should I focus on?"
   }
   ```
   Returns immediately with `jobId`.

3. **Async Processing (scheduleWorker.js):**
   - Worker receives job from Redis queue
   - Fetches task records from PostgreSQL
   - Sends task list + prompt to Gemini API
   - Handles rate limiting (15 req/min) with exponential backoff
   - Stores recommendation in the `ScheduleJob` table

4. **Status Polling (aiRoutes.js):**
   ```javascript
   GET /api/ai/schedule/:jobId
   ```
   Client polls this endpoint until `status === "complete"`

### Notification System

**Files:** `utils/notificationScheduler.js`, `utils/notificationService.js`

Uses `node-cron` to trigger background jobs at fixed intervals:

- **Overdue Task Emails:** Runs every hour, finds overdue tasks, sends SMTP emails
- **Reminder Emails:** Checks tasks with reminder dates, sends template-based emails
- **Email Template Rendering:** HTML templates with user-friendly formatting

### Badge & Achievement System

**File:** `utils/badgeManager.js`

Implements progressive badge milestones:

- **Task Completion Track:** 
  - Task Initiate (5 tasks) → Task Navigator (15) → Task Master (50) → Task Legend (100)
  
- **Streak Track:**
  - Streak Starter (3 days) → Streak Champion (7 days) → Streak Titan (30 days)

Badges are awarded automatically when thresholds are reached. Metadata is stored in the `Badge` table.

### Productivity Scoring

**File:** `utils/productivityManager.js`

Calculates a dynamic productivity score based on:

- Task completion rate
- Priority weighting (high-priority tasks worth more points)
- Daily consistency
- Category performance

### Analytics Engine

**Files:** `utils/analyticsManager.js`, `utils/statsManager.js`

Tracks:

- **Completion Streaks:** Consecutive days of task completions
- **Completion Times:** Historical task completion timestamps
- **Weekly Trends:** Week-over-week comparisons
- **Category Breakdown:** Performance by task category

---

## Database Models

The active application schema is defined in `server/prisma/schema.prisma`. User-owned records reference a Clerk user ID with foreign keys and cascade deletion; chats own ordered message rows, while completion-time task references are set null when a task is deleted.

### PostgreSQL Models

| Model | Purpose | Key Fields |
|-------|---------|-----------|
| **User** | Clerk identity and owner row | Clerk subject ID, email, name |
| **Task** | Task records | title, priority, category, due date, completion |
| **Note** | Notes and reminders | content, pin/archive/trash flags, reminder |
| **Chat / ChatMessage** | Chat history with normalized messages | chat owner, ordered message type/content |
| **ScheduleJob** | Async AI job state | BullMQ ID, owner, status, response |
| **Badge** | Achievement progress | task/streak badge JSON, earned milestones |
| **CompletionStreak** | Daily streaks | current/longest streak, completed dates |
| **CompletionTime** | Task completion durations | owner, optional task FK, completion hours |
| **ProductivityScore** | Weekly productivity | owner, week, per-day score JSON |
| **UserStats** | Historical aggregate data | assignment/completion totals, daily and category JSON |
| **LegacyAccount** | Existing password-based Mongo accounts | imported separately from Clerk identities |

### Relationship Flow

```
User (1) ──┬──→ (N) Task
           ├──→ (N) NoteForm
           ├──→ (N) Chat
           ├──→ (N) Badge
           ├──→ (N) ScheduleJob
           ├──→ (1) CompletionStreak
           ├──→ (N) CompletionTime
           ├──→ (N) ProductivityScore
           └──→ (1) UserStats
```

### Prisma Query Examples

**Get user's pending tasks with latest updates:**
```javascript
prisma.task.findMany({
  where: { user: userId, completed: false },
  orderBy: { dueDate: 'asc' },
  take: 20
});
```

**Find completed tasks for analytics:**
```javascript
prisma.task.count({
  where: { user: userId, completed: true, completedAt: { gte: lastWeek, lte: now } }
});
```

**Get user's achievement badges:**
```javascript
prisma.badge.findUnique({ where: { user: userId } });
```

---

## API Endpoints Overview

### Tasks
- `POST /api/tasks` — Create task
- `GET /api/tasks` — Get all user tasks
- `PUT /api/tasks/:id` — Update task
- `DELETE /api/tasks/:id` — Delete task
- `PATCH /api/tasks/:id/complete` — Mark task complete

### Notes
- `POST /api/notes` — Create note
- `GET /api/notes` — Get all notes
- `PUT /api/notes/:id` — Update note
- `DELETE /api/notes/:id` — Delete note
- `PATCH /api/notes/:id/archive` — Archive note
- `PATCH /api/notes/:id/pin` — Pin/unpin note

### AI & Scheduling
- `POST /api/ai/schedule` — Enqueue schedule job
- `GET /api/ai/schedule/:jobId` — Check job status & results

### Chat
- `GET /api/chat/:userId` — Get chat history
- `POST /api/chat` — Send chat message

### Notifications
- `GET /api/notifications` — Get user notifications
- `PATCH /api/notifications/:id/read` — Mark as read

### Auth
- `GET /api/auth/profile` — Get user profile
- `POST /api/auth/logout` — Logout user

---

## Environment Variables Reference

### Server (`.env` in `server/` folder)

Set the local PostgreSQL target separately in `server/.env.postgres` using `server/.env.postgres.example`. The runtime validates that this URL points only to `127.0.0.1:5433/chronosync_app`.

```env
# Server
PORT=5000
NODE_ENV=development

# Optional read-only MongoDB source for the one-time transfer script
# MONGO_URI=mongodb://localhost:27017/chronosyncDB

# Authentication
CLERK_SECRET_KEY=sk_test_xxxx
CLERK_PUBLISHABLE_KEY=pk_test_xxxx

# AI
GEMINI_API_KEY=your_gemini_api_key

# Redis & BullMQ
REDIS_URL=redis://localhost:6379
# Format: redis://:<password>@<host>:<port>
# For Upstash: rediss://default:<password>@<host>:<port>

# Email (SMTP)
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_USER=your_email@gmail.com
EMAIL_PASS=your_app_password

# Environment
DEBUG=false
```

### Client (`.env.local` in `client/` folder)

```env
VITE_CLERK_PUBLISHABLE_KEY=pk_test_xxxx
VITE_API_BASE_URL=http://localhost:5000/api
```

---

## Performance & Testing

The automated server tests cover the benchmark workload contract, scheduling score behavior, API ID serialization, and Prisma engagement updates. Run `npm test` from `server/`.

The database benchmark uses a deterministic shared dataset and isolated local databases. Historical MongoDB latency figures are not equivalent to PostgreSQL API latency and should not be presented as a verified end-to-end speedup. See [`server/benchmarks/postgres-investigation.md`](server/benchmarks/postgres-investigation.md) for before/after plans and measurements.

---

## Live Demo

🚀 **Hosted Application:** [ChronoSync](https://chronosync-1.onrender.com)  
📱 **Frontend:** Deployed on Vercel  
⚙️ **Backend API:** Deployed on Render  
🗄️ **Database:** The deployed demo may still use the previously deployed database configuration; the local application migration does not change production resources.
📨 **Queue System:** Redis (Upstash for serverless)

---

## Production Deployment Guide

### Architecture for Production

```
┌──────────────────────────────────────────────────────────────────┐
│                    CDN / Load Balancer                            │
└─────────────────────────────┬──────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        │                     │                     │
    ┌───▼────┐          ┌────▼────┐         ┌─────▼──┐
    │ Vercel │          │ Render   │  ┌──────┤ Render │
    │ React  │          │ API-01   │  │      │ Worker │
    │ (CDN)  │          └────┬─────┘  │      └────────┘
    └────────┘               │        │
                    ┌────────┴───┬────┘
                    │            │
                ┌───▼──┐     ┌───▼──────┐
                │ API  │     │ API      │
                │ 02   │     │ 03       │
                └────┬─┘     └──┬───────┘
                     │          │
        ┌────────────┴──────────┘
        │
    ┌───▼─────────────────────────┐
    │   PostgreSQL Database       │
    │ (Remote deployment pending) │
    └──────────────────────────────┘
        ▲
        │
    ┌───┴──────────────────────────┐
    │  Upstash Redis (Serverless)   │
    │  BullMQ Queue Storage         │
    └───────────────────────────────┘
```

### Deployment Steps

> **Deployment is not migrated by this local change.** The active server currently enforces the local `chronosync_app` target (`127.0.0.1:5433`). Do not deploy this configuration to Render or point it at production MongoDB; the production database has not been changed. A separate deployment-target migration and environment guard update is required before remote deployment.

#### 1. Prepare Server for Render

Create `render.yaml` in root:
```yaml
services:
  - type: web
    name: chronosync-api
    runtime: node
    buildCommand: "cd server && npm install"
    startCommand: "cd server && npm start"
    envVars:
      - key: MONGO_URI
        sync: false
      - key: CLERK_SECRET_KEY
        sync: false
      - key: REDIS_URL
        sync: false
      - key: GEMINI_API_KEY
        sync: false

  - type: worker
    name: chronosync-worker
    runtime: node
    buildCommand: "cd server && npm install"
    startCommand: "cd server && npm run worker"
    envVars:
      - key: MONGO_URI
        sync: false
      - key: REDIS_URL
        sync: false
      - key: GEMINI_API_KEY
        sync: false
```

#### 2. Deploy to Render

1. Push code to GitHub
2. Login to [Render](https://render.com)
3. Click "New" → "Web Service"
4. Connect GitHub repository
5. Set environment variables in Render dashboard
6. Deploy

#### 3. Deploy Frontend to Vercel

1. Push `client/` folder to GitHub
2. Login to [Vercel](https://vercel.com)
3. Click "Import Project"
4. Select the repository
5. Set build command: `npm run build`
6. Set environment variables
7. Deploy

#### 4. Configure Redis on Upstash

1. Create account on [Upstash](https://upstash.com)
2. Create new Redis database
3. Copy connection string
4. Add to server environment: `REDIS_URL=rediss://...`

### Scaling Considerations

**For 10,000+ Concurrent Users:**

1. **Database Scaling:**
   - Choose and provision a managed PostgreSQL service before enabling remote deployment
   - Use connection pooling for application traffic
   - Review query plans and indexes with representative data

2. **API Server Scaling:**
   - Deploy multiple API instances behind load balancer
   - Each instance can handle ~100 concurrent connections
   - Use connection pooling with PostgreSQL

3. **Worker Scaling:**
   - Deploy multiple worker processes
   - Each worker can handle ~50 jobs/minute
   - Monitor queue depth and scale up if needed

4. **Redis Scaling:**
   - Use Redis Cluster for horizontal scaling
   - Monitor memory usage (BullMQ keeps job history)
   - Set appropriate job expiration times

**Monitoring & Observability:**
- Set up error tracking (Sentry)
- Monitor Redis queue depth and job processing time
- Log worker errors and retries
- Set up email alerts for critical failures

---

## Troubleshooting

### Common Issues & Solutions

#### ❌ "Worker not processing jobs"

**Check 1:** Is the worker process running?
```bash
ps aux | grep scheduleWorker
```

**Check 2:** Is Redis connected?
```bash
cd server
npm run dev:worker
# Look for: "Worker started, listening for queue 'schedule'..."
```

**Check 3:** Check Redis connection string
```env
# Verify REDIS_URL format in .env
redis://localhost:6379  # Local
rediss://default:password@host:port  # Upstash
```

#### ❌ "Gemini API rate limit exceeded"

**Solution:** The worker implements exponential backoff, but if still hitting limits:
- Upgrade Gemini API plan
- Add request throttling in `workers/scheduleWorker.js`
- Increase delay between retries (currently 600ms base)

#### ❌ "PostgreSQL connection error"

**Solution:**
- Verify Docker Desktop is running and the PostgreSQL service is healthy
- Ensure `server/.env.postgres` targets local `chronosync_app` on port 5433
- Apply pending migrations with `npm run db:migrate:deploy`
- For remote deployment, do not bypass the local-target guard; deployment support has not been implemented

#### ❌ "Clerk authentication failing"

**Solution:**
- Verify `CLERK_SECRET_KEY` matches your account
- Check token format (should be in Authorization header)
- Ensure Clerk frontend & backend keys match

#### ❌ "Redis memory exceeded"

**Solution:**
- Reduce job history: modify `removeOnComplete` count in `scheduleQueue.js`
- Monitor queue size: `redis-cli LLEN bull:schedule:jobs`
- Clean up old jobs manually if needed

---

## Architecture Decisions

### Why BullMQ + Redis?

1. **Reliability:** Jobs persist in Redis even if worker crashes
2. **Scalability:** Multiple workers can consume same queue
3. **Retry Logic:** Built-in exponential backoff and retry policy
4. **Observability:** Job history and debugging capabilities
5. **Decoupling:** API doesn't wait for long-running tasks

**Alternatives considered:**
- AWS SQS (no local development story)
- RabbitMQ (more complex, requires separate broker)
- node-cron only (can't scale to multiple processes)

### Why Prisma and PostgreSQL?

1. **Relational integrity:** Foreign keys and deletion behavior enforce ownership relationships
2. **Type-safe queries:** Prisma generates a client from the schema
3. **Transactions:** Related task, stats, productivity, streak, and badge updates commit together
4. **Migrations:** Versioned SQL changes are committed and applied with Prisma Migrate
5. **Analytics:** PostgreSQL aggregates, grouping, and raw SQL handle summary queries

### Why Google Gemini?

1. **Cost-effective:** Pay-per-request model
2. **Context Understanding:** Gemini understands task schedules well
3. **Availability:** Generous free tier for development
4. **Rate Limiting:** Clear limits (15 req/min) for scaling

---

## File Structure Summary

```
ChronoSync/
├── client/                          # React Frontend (Vite)
│   ├── src/
│   │   ├── components/              # Reusable UI components
│   │   ├── container/               # Page containers
│   │   ├── context/                 # React Context (Auth, Theme)
│   │   ├── pages/                   # Page routing
│   │   └── utils/                   # Helper functions
│   └── vite.config.js
│
├── server/                          # Node.js Backend
│   ├── config/                      # Configuration
│   │   ├── prisma.js                # PostgreSQL Prisma client
│   │   └── redis.js                 # Redis connection
│   │
│   ├── prisma/                      # PostgreSQL schema and migrations
│   ├── models/                      # Retained legacy Mongoose schemas
│   │   ├── User.js
│   │   ├── Task.js
│   │   ├── NoteForm.js
│   │   ├── Badge.js
│   │   └── ...
│   │
│   ├── routes/                      # API endpoints
│   │   ├── taskRoutes.js
│   │   ├── noteRoutes.js
│   │   ├── aiRoutes.js              # AI scheduling endpoints
│   │   ├── chatRoutes.js
│   │   ├── notificationRoutes.js
│   │   └── authRoutes.js
│   │
│   ├── queues/                      # BullMQ job queues
│   │   └── scheduleQueue.js         # Main job queue definition
│   │
│   ├── workers/                     # Job processors
│   │   └── scheduleWorker.js        # Standalone worker process
│   │
│   ├── utils/                       # Business logic & services
│   │   ├── scheduleScoring.js       # Task scoring algorithm
│   │   ├── notificationScheduler.js # Cron jobs
│   │   ├── notificationService.js   # Email delivery
│   │   ├── badgeManager.js          # Badge progression
│   │   ├── productivityManager.js   # Productivity tracking
│   │   ├── analyticsManager.js      # Analytics computation
│   │   ├── statsManager.js          # Statistics aggregation
│   │   └── emailTemplates.js        # Email templates
│   │
│   ├── middleware/                  # Express middleware
│   │   └── clerkAuth.js             # Authentication middleware
│   │
│   ├── server.js                    # Main Express app
│   ├── package.json                 # Backend dependencies
│   └── Dockerfile                   # Docker configuration
│
├── README.md                        # This file
├── ENV_SETUP.md                     # Environment setup guide
├── GEMINI_SETUP.md                  # Gemini API setup guide
└── .env.example                     # Environment template
```

---

## Contributing

We welcome contributions! Please:

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

### Code Style

- Use consistent indentation (2 spaces)
- Follow naming conventions (camelCase for variables, PascalCase for components)
- Add JSDoc comments for complex functions
- Write tests for new features

---

## Support & Contact

Have questions or found a bug? 

- 📧 Email: [your-email@example.com](mailto:your-email@example.com)
- 🐛 Issues: [GitHub Issues](https://github.com/imsachin001/ChronoSync/issues)
- 💬 Discussions: [GitHub Discussions](https://github.com/imsachin001/ChronoSync/discussions)

---

## License

This project is licensed under the MIT License — see [LICENSE](LICENSE) file for details.

---

## Acknowledgments

- **Google Gemini AI** for intelligent scheduling recommendations
- **Clerk** for secure authentication
- **Prisma & PostgreSQL** for relational data persistence
- **BullMQ & Redis** for reliable async job processing
- **React & Vite** for modern frontend tooling
- **Express.js** for elegant backend framework

---

**Made with ❤️ by [imsachin001](https://github.com/imsachin001)**
