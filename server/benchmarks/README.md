# ChronoSync database benchmarks

## Source audit before script changes

The existing benchmark scripts define these workloads. The database, user, and
date parameters are retained conceptually; the new harness uses the canonical
synthetic dataset and a fixed time anchor instead of random/current-time data.

### `utils/measureIndexPerformance.js` — six explain cases

| # | Original case | Original filter/sort | Source note |
|---|---|---|---|
| 1 | Tasks for user | `user: user1`, sort `dueDate` ascending | All matching rows |
| 2 | Overdue tasks | `user: user1`, `dueDate <= today`, `completed: false` | No sort |
| 3 | Upcoming tasks | `user: user1`, `today <= dueDate <= today + 7 days`, `completed: false` | No sort |
| 4 | Completed tasks | `user: user1`, `completed: true`, sort `completedAt` descending | All matching rows |
| 5 | “Count pending tasks” | `user: user1`, `completed: false` | Despite its label, source calls `Task.find()` and explains a row-returning query; it does not count. |
| 6 | Week-over-week | `user: user1`, `createdAt >= one week ago`, sort `createdAt` descending | Does not filter on `completed`. |

### `utils/scalePerformanceTest.js` — four scale cases

The script repeats cases 1–4 at 5K, 10K, 50K, and 100K rows. Its completed
query has no `.limit(50)` in the source, although some documentation describes
a limit. The benchmark keeps the source behavior (no limit).

### Safety and result provenance

The original scripts mutated their connected MongoDB database: the index
measurement script cleared the task collection, the scale script cleared and
repopulated it with random records, and the before/after script dropped and
recreated indexes. They now require a separately named benchmark database and
the benchmark-only connection variable. No script falls back to the
application `MONGO_URI`.

The existing 107 ms and 47 ms figures and their captured output files are
historical results and are not overwritten or presented as results from the
new cross-database benchmark. The old random-data setup cannot reproduce them
exactly.

The documentation claim of “17 queries” is **not supported as 17 distinct,
measured benchmark cases by the source**. The measurement script has six
explain cases and the scale script has four cases, with four overlapping query
shapes. The application has additional database call sites, but those are not
17 separately defined benchmark workloads in these scripts. In particular,
there is no priority-filter benchmark case in either script.

## Isolated local databases

Copy `.env.benchmark.example` to `.env.benchmark` in this directory. The
example values are for local-only use; do not put production credentials or
data in this file. Start the isolated Docker services from `server/`:

```powershell
docker compose --env-file benchmarks/.env.benchmark -f benchmarks/docker-compose.yml up -d --wait
npm run prisma:push:benchmark
npm run benchmark:generate
npm run benchmark:compare
```

The MongoDB and PostgreSQL endpoints are bound to loopback on ports 27018 and
5433. The application’s regular database variables are not read by benchmark
scripts. Container volumes and data/results directories are ignored by Git.

The generator writes a deterministic 100,000-row JSONL dataset to
`benchmarks/data/tasks.jsonl` using the fixed seed in `.env.benchmark`. The
same rows and ID prefix are loaded into each isolated database at each scale.
Query latency is measured end-to-end through Mongoose and Prisma, with warm-up
iterations excluded; reports contain average, p50, p95, and p99. Result files
are written under `benchmarks/results/` and are not committed.

Never point benchmark variables at an application or production database.

## Concurrent API task-list benchmark

`node benchmarks/apiLoad.js` exercises the existing `GET /api/tasks` database
query and response shape against both isolated benchmark databases. It binds
temporary adapters to loopback only, fixes the test identity to
`bench-user-001`, and bypasses Clerk only inside those adapters; it does not
change the production API or read the application `.env` files.

The harness first compares the full task-list results, then sends three
simultaneous bursts of 100, 500, and 1,000 requests to each backend. Requests
in each burst equal the concurrency. It reports
HTTP latency, database query-call round-trip time, throughput, errors, payload
bytes, and a semantic result digest. Database timing includes ORM/driver
transfer and decoding, not just server-side SQL execution. Each concurrency
level combines three separate bursts; this is still a short local load test,
not a long-duration steady-state capacity test.

The canonical user has 20,000 tasks, which makes the 1,000-concurrent-request
full-response test too resource-intensive for this local setup. The harness
therefore creates a temporary separate API test user with 100 rows copied from
the canonical dataset in each isolated database. It exercises the same
unpaginated route and serializer, and removes the fixture afterward, verifying
that each database returns to exactly 100,000 rows. This measures the API under
concurrency for a 100-task user; it is not a full-size, 20,000-row-per-response
stress test. Run only against the isolated local benchmark services. Results
are saved under the ignored `benchmarks/results/` directory.

## Concurrent task write benchmark

Run `npm run benchmark:api-writes` against the isolated services. A bounded
smoke test is available with `npm run benchmark:api-writes:smoke`. The full
run warms each operation once, then performs three bursts each at 100, 500, and
1,000 concurrent requests for task creation and completion. It exercises
`POST /api/tasks` and the existing completion route
`PATCH /api/tasks/:id/toggle`; production routes and database configuration
are not modified.

Every request gets a unique test user. Create requests use task fields from
the canonical dataset; completion requests use temporary incomplete copies of
canonical tasks. The harness verifies task responses and checks user stats,
productivity scores, completion streaks, badges, and completion-time records.
It reports task-result semantic equivalence, per-side-effect verification,
API latency, ORM/business-workflow latency (including PostgreSQL transaction
commit), throughput, and error rate. Workflow time is not raw SQL execution
time.

The test fixtures are removed after each burst. The server verifies that each
isolated database still has exactly the canonical task count before shutting
down. PostgreSQL support tables are temporary; pre-existing empty MongoDB
support collections are retained, and any newly created benchmark collections
are dropped on clean shutdown. Use only the isolated local benchmark services.

Two implementation differences are recorded rather than hidden: the isolated
PostgreSQL benchmark table currently stores task IDs in `CHAR(24)`, so its
loopback adapter supplies opaque 24-hex IDs instead of Prisma's CUID default;
the legacy MongoDB productivity helper uses the current-week score row while
the Prisma helper uses the task's due-date week. Per-day score totals are
verified, but week keys are not treated as equivalent for off-week tasks.
The side-effect verifier also detects that the legacy MongoDB stats helper
leaves the per-day `dailyStats` counters at zero even while aggregate counters
change; the Prisma workflow updates those daily counters. This is reported as
an existing behavior difference, not changed by the benchmark.
Side-effect failures are preserved in the JSON report and are not counted as
successful result equivalence. Reports are written to the ignored
`benchmarks/results/` directory.

The latest full run used the canonical 100,000-task dataset, Node 23.5.0, and
20 connections per database. PostgreSQL returned Prisma `P2028` transaction
start timeouts under load; PostgreSQL API p95 below is computed over successful
responses only, with failed requests shown separately. Successful throughput
is used here so failed attempts do not inflate RPS.

| Workflow | Concurrency | Mongo API p95 / successful RPS | PostgreSQL API p95 / successful RPS | PostgreSQL errors |
|---|---:|---:|---:|---:|
| Create | 100 | 1,178 ms / 95.80 | 1,050 ms / 102.90 | 0% |
| Create | 500 | 5,826 ms / 93.17 | 2,658 ms / 85.79 | 52.73% |
| Create | 1,000 | 8,708 ms / 115.27 | 3,240 ms / 64.22 | 78.33% |
| Complete | 100 | 2,247 ms / 50.30 | 2,667 ms / 34.51 | 14.33% |
| Complete | 500 | 9,297 ms / 57.16 | 4,215 ms / 35.65 | 74.00% |
| Complete | 1,000 | 22,508 ms / 49.77 | 7,814 ms / 24.17 | 86.27% |

These are local benchmark observations, not a claim that one database is
universally faster: PostgreSQL had transaction errors for completion at
100-concurrency and for both workflows at 500 and 1,000; MongoDB's per-day
stats verification failed. Full average,
p50, p95, p99, workflow timings, error counts, and verification details are in
the generated JSON report.
