# What batching a read-only tool step buys (plans/17 NF8)

`plugins/agent-loop/src/tool-scheduler.ts` runs a run of read-only tool calls up to `toolConcurrency` wide and commits
the results in call order. That it keeps the order is tested
([`../test/tool-scheduler.test.ts`](../test/tool-scheduler.test.ts)); what a batched step is worth in wall time was not
measured anywhere. This is the measurement.

```sh
node plugins/agent-loop/bench/tool-batch.ts [rounds] [calls] [MiB per file]   # 9 rounds, 10 calls, 4 MiB by default
```

Each round runs the same ten reads of one 4 MiB file three ways on the same warm file — a plain sequential loop with no
scheduler at all, a step at `concurrency: 1`, and a step at `concurrency: 8` — so a spike in machine load lands in all
three arms of its round. Every read is a real `FileSystem.readFile`; every step announces its slot, reads, then waits
for the preceding slot before committing, which is the shape `turn.ts` gives a tool. The script exits non-zero unless
all ten reads commit in call order, all of them, and all with the file's size: proved by making the callback commit
indices 1 and 0 swapped, which exits 1 with `the 1-wide step committed out of call order: 1, 0, 2, …`.

## Numbers

AMD Ryzen 7 3800X (8 cores, 16 threads), 25 GiB, Linux, Node 24. **Load average 19.86 at the run** (this box also
serves other work), so these are loaded-machine numbers: the win is narrower here than it would be on an idle machine,
and an earlier run at load 22 saw one round where batching lost (the per-round win ranged −37.5 to 40.4 ms).

| row                                          | median  | min  | max  |
| -------------------------------------------- | ------- | ---- | ---- |
| the same reads in a plain loop, no scheduler | 22.5 ms | 17.0 | 37.4 |
| serial step (concurrency 1), wall            | 24.8 ms | 19.2 | 35.0 |
| batched step (concurrency 8), wall           | 12.1 ms | 7.1  | 18.9 |
| serial step, the ten reads alone             | 24.2 ms | 18.6 | 34.4 |
| batched step, the ten reads alone            | 60.1 ms | 40.8 | 99.7 |
| the batching win, paired per round           | 15.4 ms | 4.9  | 22.8 |

One read of the file: 2.42 ms.

## What it says

1. **Batching halves a ten-read step**: 24.8 ms serial against 12.1 ms batched, paired 15.4 ms per round over nine
   rounds, every round positive at this load.
2. **The work does not shrink, the wait does.** The ten reads summed take 24.2 ms serially and 60.1 ms at eight wide:
   the same bytes move through fewer threads, each read slower, and the step still finishes sooner. Batching buys wall
   time, not throughput, which is the right trade for a tool step nobody pays for twice.
3. **The scheduler itself is cheap**: 24.8 ms of step against 22.5 ms of plain loop, ~2.3 ms of choreography for ten
   calls. A batch of reads that each take microseconds cannot pay for that, which is why the win disappears as the reads
   get faster.
4. **Order held in all 18 steps** measured (the two arms that use the scheduler, nine rounds each); the check is part of
   the run, not a separate assertion.

## Scope

The scope this bench provides has no journal: `plugins/agent-loop`'s own dependency set has no SQLite driver, so a bench
in this package cannot start `runsPlugin`, and `scheduleTools` reads only `mode` from the scope (every other member
belongs to `activity`, which the bench never calls, and reaching one dies loudly). The numbers are therefore the
scheduler plus the reads; a real step also commits each activity to the journal, which lands in both arms.
