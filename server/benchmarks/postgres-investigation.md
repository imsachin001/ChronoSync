# PostgreSQL benchmark investigation

## Scope and reproducibility

This investigation used only the loopback Docker PostgreSQL benchmark database
(`chronosync_benchmark`) and MongoDB benchmark database. The application
connection settings and production databases were not used or changed.

Both latency runs used the canonical 100,000-task JSONL dataset (SHA-256
`8363c2a6b4e0572d6c998394b83b7a6b762354506c77523b6912b7763438fdf6`), seed
`20261206`, fixed as-of date `2026-12-01T00:00:00Z`, 10 warmups and 100 measured
iterations per workload. PostgreSQL seeding runs `ANALYZE tasks` before
measurement. Each workload materializes all matching task rows, as the
existing Prisma implementation does.

`postgres-plans-before.json` and `postgres-plans-after.json` contain all six
full `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SUMMARY)` plans and the index
inventories. They are in the ignored local `benchmarks/results/` directory.
The latency reports referenced below are likewise local and ignored.

## Source workload inventory

The six cases are defined in `workloads.js`: all user tasks by due date,
overdue incomplete tasks, upcoming incomplete tasks for seven days, completed
tasks by completion date, pending task rows, and tasks created in the last
week. The “Count pending tasks” label in the old script is inaccurate: both
implementations fetch and materialize 13,996 task rows; neither runs `COUNT`.

## Index findings from plans

There were no sequential scans. Plans use bitmap index/heap scans, with
parallel bitmap heap scan plus `Gather Merge` for the all-user listing.

| Workload | Before plan | After plan | Finding |
|---|---|---|---|
| All tasks, due-date order | Bitmap scan on `tasks_user_id_idx`, then parallel sort of 20,000 rows | Bitmap scan on the new `(user_id, "createdAt" DESC)` index, then parallel sort of 20,000 rows | Existing `(user_id, "dueDate")` was not selected. The new index does not remove the due-date sort. About 3,300 shared buffers are touched. |
| Overdue incomplete | `(user_id, "dueDate", completed)` index; 7,039 rows returned | Planner chose `(user_id, completed, "createdAt" DESC)` and filtered on due date; 6,957 extra rows removed | The new partial open/due index was not selected for this range in the captured final plan. No plan-based overdue improvement is claimed. |
| Upcoming incomplete, seven days | `(user_id, "dueDate", completed)` bitmap index scan, 602 rows | Partial `(user_id, "dueDate") WHERE completed = false`, 602 rows | The partial index is selected and avoids needing `completed` as a trailing key after a date range. |
| Completed, completion-date order | Bitmap scan on `(user_id, completed, "createdAt" DESC)` plus 6,004-row in-memory sort | Same index family and in-memory sort | The separate existing `(user_id, completed, "completedAt")` and a trial partial sort index were not selected. The trial index was removed. |
| Pending task rows | Bitmap scan on `(user_id, completed, "createdAt" DESC)`, 13,996 rows | Partial open/due index, 13,996 rows | The partial index is selected, but the query still fetches the complete rows and touches roughly 3,300 heap buffers. A separate partial `(user_id) WHERE completed = false` was not selected and was removed. |
| Created in last week, newest first | Bitmap scan on `(user_id, completed, "createdAt" DESC)` plus 435-row sort | New `(user_id, "createdAt" DESC)` index plus 435-row sort | Fewer index-buffer hits (2 vs 51 in these plan snapshots), but bitmap access still loses order and PostgreSQL keeps the small in-memory sort. |

Two additional trials were evaluated and not retained: a partial completion-date
index and a partial pending-user-only index. Neither was selected by PostgreSQL.
A `(user_id, completed, "dueDate")` trial did not change the overdue plan and
was not retained. The final isolated database keeps two added indexes:

```sql
CREATE INDEX bench_tasks_open_due_idx
  ON tasks (user_id, "dueDate")
  WHERE completed = false;

CREATE INDEX bench_tasks_user_created_desc_idx
  ON tasks (user_id, "createdAt" DESC);
```

The `optimizePostgres.js` helper is guarded to the local benchmark PostgreSQL
URL and 100,000-row benchmark dataset. Its `--baseline` mode drops only the
benchmark-added index names; it does not drop baseline indexes or task data.

## PostgreSQL `EXPLAIN ANALYZE` execution time

This is the single execution-time observation printed by each plan, **not** the
100-iteration end-to-end latency statistic. `EXPLAIN ANALYZE` executes the SQL
inside PostgreSQL; it excludes Prisma result decoding and transfer to the Node
process. These one-shot times are sensitive to host and container load.

| Workload | Before DB execution | After DB execution |
|---|---:|---:|
| All tasks by due date | 24.118 ms | 104.122 ms |
| Overdue incomplete | 12.882 ms | 22.940 ms |
| Upcoming incomplete | 0.928 ms | 1.617 ms |
| Completed by completion date | 6.178 ms | 26.989 ms |
| Pending task rows | 14.177 ms | 20.577 ms |
| Created in last week | 1.200 ms | 0.974 ms |

The plans show in-memory quicksorts (not disk-spilling sorts) for the all-user,
completed, and recent-task workloads. They also show that returning many full
rows and touching thousands of heap buffers is more substantial than the
sorts themselves for the broad user queries.

## End-to-end Prisma latency

These are complete Prisma `findMany` round trips measured with
`performance.now()`: database execution **plus** client/server round trip,
driver decoding, and materializing the returned rows. Each value is
`average / p50 / p95 / p99` in milliseconds; both runs used 10 warmups and 100
iterations.

| Workload | Before | After |
|---|---:|---:|
| All tasks by due date | 695.680 / 645.029 / 981.847 / 1,095.381 | 862.627 / 795.738 / 1,281.692 / 1,512.325 |
| Overdue incomplete | 231.500 / 216.854 / 338.585 / 368.554 | 370.073 / 314.124 / 654.708 / 997.288 |
| Upcoming incomplete | 19.104 / 17.197 / 26.183 / 41.813 | 27.903 / 26.995 / 39.444 / 40.342 |
| Completed by completion date | 214.026 / 188.618 / 320.074 / 370.466 | 263.323 / 247.037 / 352.148 / 414.031 |
| Pending task rows | 573.710 / 501.931 / 1,037.312 / 1,316.015 | 593.000 / 525.624 / 951.212 / 1,302.864 |
| Created in last week | 18.110 / 16.950 / 26.693 / 33.120 | 20.894 / 20.166 / 28.458 / 32.982 |

The after-run averages are higher for all six workloads. This is **not evidence
of a measured end-to-end performance improvement**. Because the one-shot plan
times and broad-query latency distributions varied substantially between
runs, the measurements do not establish that the indexes caused the latency
changes in either direction. A controlled, repeated A/B or ABBA run under a
quiescent host is needed before claiming a performance win. The selected
indexes are retained for the demonstrated access paths, not as a claimed
latency improvement.

## Result-equivalence check

After tuning, all six MongoDB and PostgreSQL result sets matched by row count
and sorted task-ID SHA-256:

| Workload | Rows |
|---|---:|
| All tasks by due date | 20,000 |
| Overdue incomplete | 7,039 |
| Upcoming incomplete | 602 |
| Completed by completion date | 6,004 |
| Pending task rows | 13,996 |
| Created in last week | 435 |

## Local report files

- `results/postgres-plans-before.json`
- `results/postgres-plans-after.json`
- `results/benchmark-2026-12-06T16-46-32-145Z.json`
- `results/benchmark-2026-12-06T16-58-25-770Z.json`
