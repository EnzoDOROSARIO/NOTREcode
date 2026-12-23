# What a consumer-free SQLite bus still costs (2026-11-30, Linux)

`idle-follow.ts` measures the cost that is left after the probe/backoff change (`events.notification`, VISION 16.32) on a
file-backed SQLite bus with two connections on one file: the newest-offset lookups a quiet follower makes, the full event
reads it still makes, what one subscriber costs at attach, and what a bounded burst from another connection costs to
deliver. It prints numbers; the claims about the counters themselves are held by
[`test/idle-follow-bench.test.ts`](../test/idle-follow-bench.test.ts).

```sh
taskset -c 0-3 node packages/events-bus/bench/idle-follow.ts
pnpm exec vitest run packages/events-bus/test/idle-follow-bench.test.ts
```

## The counters, and why they are told apart

Two counters sit where the cost is:

| Counter                    | What it counts                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `sql.probe`                | every `SELECT MAX(offset) AS head FROM bus_events`: an index lookup, no row, no decode     |
| `sql.read`                 | every `SELECT offset, topic, payload …`: the full event read that returns and decodes rows |
| `BusWatch.probes(watch)`   | `sql.probe` minus the transport's own `head` reads, so only the probe loop is left         |
| `watch.windows`            | each `readAfter`: its start offset, its limit and the offsets that came back               |
| `BusWatch.duplicatedReads` | a read that returned the rows an earlier read from the same offset already returned        |
| `BusWatch.compareObserved` | what a subscriber saw against what was committed: count, repeats, order, missing           |

`CurrentTransformer` is the public `effect/sql` hook that runs before a statement executes, so the counter sees the real
statement text and still runs the real SQLite call; nothing in `src/` changes. It is a fiber reference and therefore has
to wrap the reader too (`BusWatch.counted`), because a subscriber's replay reads in the subscriber's own fiber: the first
version of this bench counted the follower and silently missed every replay read, which is why the test proves the
counters before the numbers are quoted.

## Linux baseline

Host emi-fixe: AMD Ryzen 7 3800X (16 threads), WSL2 on ext4, Linux 6.18.58.1, Node 24.22.3, cores 0-3 pinned. The box
carried another session's load (load average 10.0 at the start of the pass), so the CPU column moves between passes; the
counter columns are exact. Three passes, one number per pass where it varied.

### Idle: one follower, a 2 s window after 500 ms of settling

| Scenario                                             | probes/s | full reads/s | rows read/s | CPU µs/s            |
| ---------------------------------------------------- | -------- | ------------ | ----------- | ------------------- |
| probe (default), no subscriber, empty table          | 2        | 0            | 0           | 2958 / 2271 / 2812  |
| probe (default), two subscribers, empty              | 2        | 0            | 0           | 1515 / 979 / 927    |
| probe (default), no subscriber, 10 000 rows          | 1.5-2    | 0            | 0           | 1113 / 2626 / 742   |
| poll 100 ms (the path before the probe), 10 000 rows | 0        | 10           | 0           | 24914 / 6696 / 5792 |

The first row of a pass is always the most expensive one: it is the first window in the process, and V8 is still warming
the decode path. The numbers that matter are the two columns to their left, and they are identical in every row: the probe
path makes **2 index lookups a second and no read at all**, the poll path of the same bus makes **10 full reads a second**.

### Attach, and a bounded burst from another connection

| Scenario                                | full reads | rows read | attach ms        |
| --------------------------------------- | ---------- | --------- | ---------------- |
| attach at the head, 10 000 rows         | 0          | 0         | 0.2 / 0.4 / 0.4  |
| attach replaying the table, 10 000 rows | 45-46      | 10 000    | 104 / 168 / 69.5 |

| Scenario                               | markers observed | full reads | rows per read | burst ms           |
| -------------------------------------- | ---------------- | ---------- | ------------- | ------------------ |
| another connection appends 500 markers | 500/500          | 4-5        | 100-125       | 96.7 / 98.8 / 65.1 |

Both audit lists came back empty in all three passes: no read returned the same offsets twice, and what the subscriber saw
was exactly the 500 (or 10 000) markers committed, once, in append order. The burst figure includes the writer's 500
commits (~30 µs each on this file), so it is a delivery figure, not a follower latency.

## What it says

1. **The idle cost left after the probe change is two index lookups a second.** A follower nobody publishes to runs one
   `SELECT MAX(offset)` per wake, backs off from 25 ms to 500 ms, and reads no row: `full reads/s` is 0 in every idle row.
   The wire and decode path is not touched at all, which is what "cheap wait" claims and what this pass pins.
2. **The saving against the poll path is large and it is in reads, not in wall time.** The same bus with
   `notification: 'poll'` reads the table 10 times a second, at 5.8-25 ms of CPU per second on this box against
   0.7-2.8 ms for the probe path: 5-8x fewer CPU and 10 fewer row-returning statements per second.
3. **Subscribers at the head are free; a replay is not.** Attaching at the head is one `head` read and nothing else
   (0.2-0.4 ms on a 10 000-row table). A subscriber that resumes from offset 0 reads the table in `batchSize` batches —
   45 reads for 10 000 rows, 70-170 ms — which is a per-attach cost, not an idle one.
4. **A burst from another connection costs the follower the reads the backlog needs.** 500 markers across two connections
   arrived complete, in order, once, in 4-5 reads.
5. **Counters, not a target.** Nothing here has an elapsed-time gate: the numbers a later change is judged by are
   `probes/s`, `full reads/s`, `rows read/s` and `CPU µs/s`, and the two audit lists.

## Decision threshold for a lazy follower

A lazy follower (wake on a file change instead of asking for the newest offset) would remove what remains, so it has to be
worth a second notification mechanism: another fd, another failure mode, another thing to configure per platform.

- **Build it only above 10 ms of CPU per second per idle process (1 % of one core) or above 10 probe lookups a second.**
  Today's measurement is 0.7-2.8 ms/s and 1.5-2 lookups/s: 4-14x and 5-7x below those lines, on a box that was under load.
- **Below the line, ship nothing.** A cheaper probe interval is not the way either: the backoff already spends the floor
  of one lookup per idle interval, and lowering `probeMaxIntervalMs` only multiplies exactly the cost this change removed.
- **Re-measure before reopening it** when the follower gains work per wake (a decode, a signal fan-out) or when a runtime
  subscribes to many topics: the numbers above are one bus on one file, one follower.

## What this pass cannot say

- **The probe count comes from statement text.** The counter classifies `SELECT MAX(offset)` and `SELECT offset, topic,
  payload`; a future probe that asks a different question (a `PRAGMA`, a `data_version` read) would land in `other` and be
  invisible until `BusWatch.statementKind` learns it. The test in `test/idle-follow-bench.test.ts` is what keeps that honest.
- **One host, one architecture, one filesystem.** WSL2 on ext4. `append-breakdown.md` shows the same box reading every
  layer 50-90 % higher at load 25; treat the CPU column as an order of magnitude and the counters as the signal.
- **Not measured: an idle runtime with the real core subscriptions.** The bench drains one bench topic; a real home
  subscribes to threads, messages and run status, and each parked subscriber costs a `PubSub` take, not a statement. That
  is the "two subscribers" row, and it costs the same as zero subscribers.
- **Not measured: process-level cost.** One `notre serve` also holds its HTTP, storage and plugin fibers; these numbers are
  the events bus share only.
