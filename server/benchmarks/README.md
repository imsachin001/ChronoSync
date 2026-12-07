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
