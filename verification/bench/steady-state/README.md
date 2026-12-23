# Steady-state benches

What notrecode costs while it runs, not while it starts: long streamed turns, hot reloads, long threads. Each script
prints one JSON line and never asserts on time; a regression test beside the fixed code holds what a test can hold.

```sh
taskset -c 12-15 node verification/bench/steady-state/stream-turn.ts --steps 40 --deltas 50 --subscribers 5 --runs 3
taskset -c 12-15 node --expose-gc verification/bench/steady-state/reload-generations.ts --reloads 100 --every 20 --ballast 1000000
taskset -c 12-15 node verification/bench/steady-state/snapshot-merge.ts 10000 5
node verification/bench/steady-state/stream-fanout.ts --subscribers 1 --runs 5
node verification/bench/steady-state/stream-fanout.ts --subscribers 20 --runs 5
```

| Script                  | What runs                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stream-turn.ts`        | `connectLocal` on a file home (SQLite, the bus over `bus_events`), R scripted runs of S model calls, each streaming D text deltas and one `memory_search` call, W `agent.events` readers                                                                                                                           |
| `reload-generations.ts` | one runtime watching its home `plugins/`, N edits of a plugin whose setup allocates a ballast; heap after GC per reload                                                                                                                                                                                            |
| `snapshot-merge.ts`     | the web thread view's and the TUI's update for one `messages.watch` snapshot of N messages                                                                                                                                                                                                                         |
| `stream-fanout.ts`      | `connectLocal` on a scratch home with the `server` profile, N WebSocket subscribers of one `agent.events` stream over R scripted runs of S model calls, D text deltas each; it prints the deltas each subscriber received against what it should have, so a run nobody consumed is visible instead of looking fast |

## Measured 2026-11-28

builder-wsl: AMD Ryzen 7 3800X, WSL2 (ext4 on a virtual disk), Node 24.22.3, `taskset -c 12-15`. The machine was shared with
other agents (load average 18-39), so every A/B below is interleaved and reports the range, not one number.

| Change                                              | Bench                                                             | Before                           | After                       |
| --------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------- | --------------------------- |
| SQLite `synchronous = NORMAL` under WAL             | `stream-turn.ts` 40 × 50, 5 readers, 3 runs, median per pass (×5) | 18.6 s (14.5-35.1)               | 5.8 s (4.1-6.7)             |
| tool JSON Schema built once per operation           | same                                                              | 3.80 s (3.39-4.65)               | 2.48 s (2.37-4.68)          |
| retired generation closes despite its own followers | `reload-generations.ts` 100 reloads, 7.6 MB ballast / none        | +8.44 / +0.81 MB heap per reload | +0.03 / +0.03 MB per reload |
| web: snapshot merged in one pass                    | `snapshot-merge.ts` 10 000 messages, median of 5                  | 1 718 ms                         | 33 ms                       |
| TUI: snapshot merged in one pass                    | same                                                              | 2 068 ms                         | 2.5 ms                      |

End to end through `notre serve` (bundle, WebSocket subscribers, 40 calls × 50 deltas, 5 subscribers, 3 interleaved pairs):
28.4-37.8 s before, 7.7-9.2 s after. Opening a 10 000-message thread in headless Chromium: newest message drawn after
4.9-5.4 s with one 3.0-3.3 s frame before, 2.1-3.2 s with a longest frame of 0.43-0.57 s after.

Why `synchronous = NORMAL` matters on Linux: under FULL every autocommit write fsyncs the WAL. The bus appends one
`bus_events` row per streamed agent event, so a run's text deltas each paid an fsync (traced: 1 161 inserts, 4.2 s of a
10.8 s run). macOS `fsync` does not flush the drive cache, which is why the Mac never showed it.

## What `stream-turn.ts` was not measuring (2026-11-29)

Two defects in the bench itself, found while profiling a turn on builder-wsl (AMD Ryzen 7 3800X, WSL2/ext4, Node 24.22.3,
cores 0-3, load average 8-26 during the pass). Both are fixed; neither was a product regression, both made a claim
unmeasurable.

1. **`received` was always 0.** `agent.events` delivers `Delivery` values (`{_tag: 'Delivery', cursor, event}`), and a
   subscriber that fell behind a pruned offset gets one `Lagged` instead of the events it missed. The counter read `_tag` on the wrapper, so it matched nothing and every run printed `received: 0` — the
   fan-out cost was measured, delivery was not. It now unwraps the delivery, counts `Lagged` separately, and prints
   `received/expected`: 4 model calls × 5 deltas × 2 subscribers reads `40/40` where the old counter read `0/40`.
2. **`--subscribers 0` silently ran five.** The flag parser took only values above 0 and fell back to the default, so
   the control run that measures a turn with no fan-out did not exist.

With both fixed, the fan-out is visible and paired: 6 interleaved rounds of `--steps 10 --deltas 25 --runs 2` at 0 and
5 subscribers, median of the per-round deltas **+290 ms for 2 500 delivered deltas, about 116 µs per delivery**, five of
six rounds slower with subscribers (the sixth ran while the box went from load 18 to 26). A per-delivery cost two orders
of magnitude above the bus's own pull (~1 µs/event, `packages/events-bus/bench/README.md`) is the Effect-to-Promise
crossing `Stream.toAsyncIterable` pays once per element per subscriber, plus one Schema encode per element on the SDK's
string-address path; nothing here says which of the two dominates, so no change is claimed.

Enabling the Schema JIT in this bench (as `apps/cli/src/start.ts` does for the shipped CLI) moved every number by more
than the effect it was meant to isolate, in both directions across passes: dropped as noise, the bench stays as the
runtime path runs it.

## Measured 2026-11-29 (macOS): one run per stream

Apple Silicon, Node 24, no CPU pinning, `--steps 20 --deltas 40`, median of 3 runs. `stream-fanout.ts` at 1 then 20
subscribers, before (`agent.events` runs and encodes once per subscriber) and after (`fanout: true` shares one run):

| Change                              | 1 subscriber | 20 subscribers | Cost of 19 more watchers |
| ----------------------------------- | ------------ | -------------- | ------------------------ |
| one run and one encoding per stream | 346 ms       | 885 ms         | 539 ms                   |
| after                               | 264 ms       | 691 ms         | 427 ms                   |

Same direction as the Linux box the change was found on, smaller magnitude: the scripted run itself dominates this bench
on a fast machine. Each subscriber received `800/800` deltas (20 × 40) in both cases, which is what makes the wall time
mean anything.

`stream-fanout.ts` repeated the defect `stream-turn.ts` had already fixed: it read `_tag` on the `Delivery` wrapper, so
every run printed `received: 0` and the bench timed a fan-out no subscriber received. It now shares that bench's
`deliveredTag` helper and prints `received/expected` plus a `lagged` count.
