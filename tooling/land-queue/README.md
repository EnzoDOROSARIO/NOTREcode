# land-queue

The fleet's landing queue, versioned: `landq.sh` turns `land-remote.txt` and its drain loop into a queue with one
consumer, an owned lock and one state per entry. Nobody waits to enqueue.

```sh
landq.sh enqueue <branch>... [--by <who>]   # prints QUEUED <seq> <branch>; starts the consumer if none runs
landq.sh status [--json] [--all]            # queued and running entries, the last ten finished, the consumer
landq.sh cancel <seq|branch>                # a queued entry; a running one finishes its gate first
landq.sh wait <seq> [--timeout <s>]         # block until pushed, refused or cancelled
landq.sh run                                # the consumer (exits at once when a live one holds the lock)
landq.sh unlock                             # drop a lock whose owner is gone, unreachable or silent for 5 min
```

Why: on 2026-12-06 two shell loops waited on each other for two hours. `land-line.sh` appended to `land-remote.txt` and
ran `land-remote.sh`, which exits at once when another drainer holds its lock, so the caller either read a stale
verdict or sat in its own wait.

## How it works

1. **Ledger.** `$LANDQ_DIR/ledger.tsv` is append-only, one event per line: `<seq> <time> <branch> <state> <detail>`
   (tab-separated). An entry's state is its last event: `queued`, `running`, `pushed`, `refused` (with the lander's
   reason), `host-failed` (requeued, at most twice), `cancelled`. Re-enqueueing a queued or running branch returns its
   seq.
2. **One consumer, a heartbeat, budgets.** `consumer.lock/owner` holds `<pid> <host> <start epoch> landq run` and
   `consumer.lock/heartbeat` is rewritten every 60 s beside the landing. The lock is taken over at once when its pid is
   gone or its host does not answer, and after 5 min without a heartbeat; every entry it left `running` is requeued with
   the reason written down. A running batch has its own budget: 10 min while the lander runs a test selection, 25 min
   when it runs the whole unit project (a full-lane line, or the lander's `select.note` says FULL). Past it the consumer
   ends the land-git process group it started (the pid the lander's lock names, never a pattern) and the batch is
   `host-failed` and requeued.
3. **Batches.** The consumer takes the queue's FIFO prefix, up to `LANDQ_BATCH` lines (default 4), without waiting to fill
   it, and hands it to `land-git.sh` on `LANDQ_LANDER`, which stacks them, gates the tip once and bisects a red batch so a
   line is refused only when it fails alone. A line whose own diff touches the lockfile or the test toolchain (the
   selector's full-suite rule) is gated alone and ends the batch before it, so it never makes its neighbours pay the
   whole unit project. Policy from a two-provider council on 2026-12-07 (GPT Sol, DeepSeek Flash; GitHub merge queue,
   bors-ng, Mergify, Zuul, Graphite and SubmitQueue as references).
4. **Compatibility.** Each `run` first imports `land-remote.txt` (one branch per line) as enqueues, and appends the
   lander's output to `land-queue.log`, which `auto-fix.sh` reads. After a push it starts `main-check.sh` and copies the
   lander's `known-reds.txt` and `flakes.txt`.

| Variable             | Meaning                                                                 |
| -------------------- | ----------------------------------------------------------------------- |
| `MAOCODE_FLEET_DIR`  | the fleet folder (`land-queue.log`, `main-check.sh`, `land-remote.txt`) |
| `LANDQ_DIR`          | the queue's state; default `$MAOCODE_FLEET_DIR/landq`                   |
| `LANDQ_BATCH`        | lines per batch, default 4; 1 lands one line at a time                  |
| `LANDQ_STALE`        | seconds after which a live-looking lock is stale, default 5400          |
| `LANDQ_LANDER`       | ssh host running `land-git.sh`                                          |
| `LANDQ_LAND_CMD`     | the lander command, default `bash ~/fleet/bin/land-git.sh`              |
| `LANDQ_NO_START`     | `1`: `enqueue` does not start a consumer (tests)                        |
| `LANDQ_LANDER_GATES` | the lander's gate folder, default `~/fleet/land-git-gates`              |

`test/landq-stub.sh` runs it against a fake lander: states, requeue caps, cancel, stale and unreachable owners, the
heartbeat, batch budgets, import, lanes.

## Delete branch on merge

When a batch is pushed, `land-git.sh` runs `delete-landed.sh origin <line>…` (the lander keeps a copy in `~/fleet/bin`):
each landed line's branch and its `autofix-<line>`, `agent-imp-<line>` and `relay-autofix-<line>` companions are deleted on
origin, like GitHub's "delete branch on merge" (owner, 2026-12-07). A refused line keeps its branches. Branches origin no
longer has are skipped, `main` never goes, and a failure is logged in `~/fleet/delete-landed.log` without touching the
verdict. `test/delete-landed-stub.sh` drives it against a scratch bare origin.

## Gate records

Every gate leaves one JSON line in the lander's `~/fleet/gates.jsonl` (`gates.ts`, schema `GateRecord`): the lines it
covered, the verdict and commit, the gate's and each task's seconds, the unit mode (`selected`, `full`, `nothing`) with
the refusal reason and every path that decided it, what the selection added beyond the record, the paths answered by
their package's tests because nothing traced them (`fallbacks`), each shard's host, workers, files and seconds, cache
hits, flakes, new reds and where they reran. `land-git.sh` writes it with `gates-main.ts record` from the staged tree, and
appends `SLOW <n>x the 7-day median gate (<median>)` to the verdict when the gate took over 1.5 times the median of the
previous seven days' gates in the same mode (at least five of them). The consumer mirrors the file to
`$LANDQ_DIR/gates.jsonl` after each batch.

```sh
landq.sh stats [--days 7] [--json]   # p50/p90 per task, the full-run rate and its reasons, regressions, slow gates
node tooling/land-queue/gates-main.ts backfill --log land-queue.log --file gates.jsonl   # older gates, from VERDICT lines
```

The backfill reads the verdicts that carry a gate time (2026-12-06 evening onwards), stamps each with its batch's
`=== <time> git-batch` header and folds a pushed batch into one record. On 2026-12-07 at 10:17 it found 99 gates: p50
4m44s, p90 9m25s, 70 % of them the whole unit project (added 29, toolchain 24, unrecorded input 14, deleted 2).
