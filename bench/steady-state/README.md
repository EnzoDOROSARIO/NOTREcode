# Steady-state benches

What maocode costs while it runs, not while it starts: long streamed turns, hot reloads, long threads. Each script
prints one JSON line and never asserts on time; a regression test beside the fixed code holds what a test can hold.

```sh
taskset -c 12-15 node bench/steady-state/stream-turn.ts --steps 40 --deltas 50 --subscribers 5 --runs 3
taskset -c 12-15 node --expose-gc bench/steady-state/reload-generations.ts --reloads 100 --every 20 --ballast 1000000
taskset -c 12-15 node bench/steady-state/snapshot-merge.ts 10000 5
```

| Script                  | What runs                                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stream-turn.ts`        | `connectLocal` on a file home (SQLite, the bus over `bus_events`), R scripted runs of S model calls, each streaming D text deltas and one `memory_search` call, W `agent.events` readers |
| `reload-generations.ts` | one runtime watching its home `plugins/`, N edits of a plugin whose setup allocates a ballast; heap after GC per reload                                                                  |
| `snapshot-merge.ts`     | the web thread view's and the TUI's update for one `messages.watch` snapshot of N messages                                                                                               |

## Measured 2026-11-28

emi-wsl: AMD Ryzen 7 3800X, WSL2 (ext4 on a virtual disk), Node 24.22.3, `taskset -c 12-15`. The machine was shared with
other agents (load average 18-39), so every A/B below is interleaved and reports the range, not one number.

| Change                                              | Bench                                                             | Before                           | After                       |
| --------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------- | --------------------------- |
| SQLite `synchronous = NORMAL` under WAL             | `stream-turn.ts` 40 × 50, 5 readers, 3 runs, median per pass (×5) | 18.6 s (14.5-35.1)               | 5.8 s (4.1-6.7)             |
| tool JSON Schema built once per operation           | same                                                              | 3.80 s (3.39-4.65)               | 2.48 s (2.37-4.68)          |
| retired generation closes despite its own followers | `reload-generations.ts` 100 reloads, 7.6 MB ballast / none        | +8.44 / +0.81 MB heap per reload | +0.03 / +0.03 MB per reload |
| web: snapshot merged in one pass                    | `snapshot-merge.ts` 10 000 messages, median of 5                  | 1 718 ms                         | 33 ms                       |
| TUI: snapshot merged in one pass                    | same                                                              | 2 068 ms                         | 2.5 ms                      |

End to end through `mao serve` (bundle, WebSocket subscribers, 40 calls × 50 deltas, 5 subscribers, 3 interleaved pairs):
28.4-37.8 s before, 7.7-9.2 s after. Opening a 10 000-message thread in headless Chromium: newest message drawn after
4.9-5.4 s with one 3.0-3.3 s frame before, 2.1-3.2 s with a longest frame of 0.43-0.57 s after.

Why `synchronous = NORMAL` matters on Linux: under FULL every autocommit write fsyncs the WAL. The bus appends one
`bus_events` row per streamed agent event, so a run's text deltas each paid an fsync (traced: 1 161 inserts, 4.2 s of a
10.8 s run). macOS `fsync` does not flush the drive cache, which is why the Mac never showed it.
