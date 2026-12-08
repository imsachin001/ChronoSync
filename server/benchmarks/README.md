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

Create requests use task fields from the canonical dataset; completion requests
use temporary incomplete copies of canonical tasks. The distributed-user
workload assigns one fixture user per request; the hot-user workload sends all
concurrent requests to one fixture user. The harness verifies task responses
and checks aggregate and per-day stats, productivity scores, completion
streaks, badges, and completion-time records. It reports task-result semantic
equivalence, per-side-effect verification, API latency, ORM/business-workflow
latency (including PostgreSQL transaction commit), throughput, and error rate.
Workflow time is not raw SQL execution time.

The test fixtures are removed after each burst. The server verifies that each
isolated database still has exactly the canonical task count before shutting
down. PostgreSQL support tables are temporary; pre-existing empty MongoDB
support collections are retained, and any newly created benchmark collections
are dropped on clean shutdown. Use only the isolated local benchmark services.

The benchmark maps both adapters' productivity writes to the current-week
score row, matching the legacy helper and dashboard behavior. This is a
benchmark-only parity correction; production Prisma still writes by task
due-date week. The isolated Mongo adapter updates the cast Mongoose dailyStats
subdocument correctly; the production Mongo helper's first-write dailyStats
bug is unchanged. Mongo Mongoose `VersionError`s from concurrent shared-user
stats writes are recorded as side-effect errors, matching production's
log-and-continue behavior instead of incorrectly returning an HTTP failure.
The PostgreSQL benchmark table stores task IDs in `CHAR(24)`, so its adapter
uses opaque 24-hex IDs instead of Prisma's CUID default.

### Latest full-run results

The latest run used the canonical 100,000-task dataset (SHA-256
`8363c2a6b4e0572d6c998394b83b7a6b762354506c77523b6912b7763438fdf6`), Node
23.5.0, 20 Prisma connections, one verified warm-up per operation/workload,
three measured bursts per concurrency, and independently randomized backend
order. API p95/p99 below use successful responses only; failed requests are
shown in the error counts, and all-attempt latency percentiles are retained in
the JSON report. RPS is successful responses per second. The report contains
average, p50, p95, and p99 for both successful and all-attempt API latencies,
as well as ORM/business-workflow latency.

| Workflow | User pattern | Concurrency | Mongo HTTP errors / side-effect VersionErrors | PostgreSQL errors | API p95/p99 / successful RPS Mongo | API p95/p99 / successful RPS PostgreSQL | Verified bursts Mongo / PostgreSQL |
|---|---|---:|---:|---:|---:|---:|---:|
| Create | Distributed | 100 | 0 / 0 | 0/300 (0%) | 1,181/1,190 ms / 97.28 | 972/990 ms / 111.26 | 3/3 / 3/3 |
| Create | Distributed | 500 | 0 / 0 | 591/1,500 (39.40%) | 4,456/4,501 ms / 121.95 | 2,413/2,476 ms / 122.25 | 3/3 / 0/3 |
| Create | Distributed | 1,000 | 0 / 0 | 2,345/3,000 (78.17%) | 7,167/7,298 ms / 138.38 | 3,069/4,093 ms / 63.52 | 3/3 / 0/3 |
| Create | Hot user | 100 | 0 / 16 | 0/300 (0%) | 787/790 ms / 144.20 | 1,859/1,931 ms / 57.33 | 0/3 / 0/3 |
| Create | Hot user | 500 | 0 / 1,126 | 1,131/1,500 (75.40%) | 5,085/5,124 ms / 114.45 | 2,881/3,747 ms / 39.67 | 0/3 / 0/3 |
| Create | Hot user | 1,000 | 0 / 2,799 | 2,544/3,000 (84.80%) | 8,338/8,455 ms / 121.67 | 2,951/3,061 ms / 49.54 | 0/3 / 0/3 |
| Complete | Distributed | 100 | 0 / 0 | 0/300 (0%) | 2,022/2,028 ms / 53.21 | 1,856/1,886 ms / 61.48 | 3/3 / 3/3 |
| Complete | Distributed | 500 | 0 / 0 | 853/1,500 (56.87%) | 9,130/9,188 ms / 59.15 | 4,639/5,100 ms / 50.45 | 3/3 / 0/3 |
| Complete | Distributed | 1,000 | 0 / 0 | 2,488/3,000 (82.93%) | 17,335/17,456 ms / 60.31 | 5,726/6,228 ms / 34.24 | 3/3 / 0/3 |
| Complete | Hot user | 100 | 0 / 51 | 119/300 (39.67%) | 1,649/1,652 ms / 68.43 | 2,832/3,147 ms / 20.53 | 0/3 / 0/3 |
| Complete | Hot user | 500 | 0 / 900 | 1,261/1,500 (84.07%) | 9,647/9,699 ms / 61.30 | 4,878/5,145 ms / 18.77 | 0/3 / 0/3 |
| Complete | Hot user | 1,000 | 0 / 2,738 | 2,704/3,000 (90.13%) | 16,873/17,173 ms / 62.57 | 6,117/6,522 ms / 15.76 | 0/3 / 0/3 |

Most PostgreSQL errors were Prisma `P2028` with
`Unable to start a transaction in the given time.` Prisma Client 6.19.3 used a
20-connection pool with the default interactive-transaction `maxWait` of
2,000 ms and timeout of 5,000 ms; PostgreSQL reported `max_connections=100`,
two current-database connections, and no lock waits in the pre-load snapshot.
This points to Prisma-side transaction acquisition queueing under load, not
PostgreSQL exhausting its configured server connections. One hot-user
completion request expired at 5,000 ms (5,590 ms elapsed), consistent with
additional per-user contention. No pool or timeout settings were changed.

The preceding full run incorrectly surfaced Mongo `VersionError`s as HTTP
failures. The corrected run reports zero Mongo HTTP failures but separately
records those side-effect errors (up to 2,799 during hot-user creation and
2,738 during hot-user completion); this is a measurement correction, not a
reliability improvement. PostgreSQL error rates remained high above 100
concurrent requests. All warm-up checks passed. Distributed-user side effects
verified for all Mongo bursts and for PostgreSQL at concurrency 100; failed
PostgreSQL requests prevented verification at 500 and 1,000. Hot-user
side-effect verification failed for both databases at every concurrency,
showing shared-record counter loss/contention despite some successful HTTP
responses. These runs do not establish full correctness parity or a
PostgreSQL performance win.

Each burst's fixtures were removed and verified; both databases returned to
the canonical 100,000 task rows, and benchmark-owned PostgreSQL support tables
were dropped on shutdown. Full response semantics, average/p50/p95/p99,
successful and all-attempt latency, workflow timing, error metadata, and
side-effect details are in
[`api-write-load-1796717337084.json`](./results/api-write-load-1796717337084.json).
Reports are written to the ignored `benchmarks/results/` directory.
