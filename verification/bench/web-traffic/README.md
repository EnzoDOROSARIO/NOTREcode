# Web traffic: per-operation call and byte budgets

```sh
node verification/src/scratch/main.ts record --dir <scratch> --minutes 5 --thread-tabs 0 --no-host-panel --out <out>
node verification/bench/web-traffic/judge.ts idle <out>/summary.json
```

`judge.ts` reads a `scratch record` `summary.json` and judges it against one scenario of `budgets.json`: the window's
total WebSocket calls and logical bytes received, each operation the baseline recorded, and `unlisted` for an operation
the baseline never saw (a new poll). A value at its ceiling is in budget. It prints the totals and every red row and
exits 1 on any red row. `verification/test/traffic-budget.test.ts` holds the judge to that.

CI runs `verification/test/web-traffic-budget.system.test.ts` in the `system` job: it starts a scratch instance, records
`cold` (30 s) and `idle-2min`, and fails on any red row. The 5-minute scenarios stay manual.

| Scenario          | Recording (`recorder` in `budgets.json`) | Baseline (2026-12-20, `main` `bfa30728`)  | Total ceiling          |
| ----------------- | ---------------------------------------- | ----------------------------------------- | ---------------------- |
| `cold`            | 30 s, list tab, Host panel open          | 88 calls, 4 029 kB                        | 110 calls, 4 836 kB    |
| `idle`            | 5 min, list tab, Host panel closed       | 97 calls, 284 kB                          | 100 calls (the target) |
| `idle-host-panel` | 5 min, list tab, Host panel open         | 142 calls, 6 187 kB (84 calls Host panel) | 178 calls, 7 425 kB    |
| `idle-2min`       | 2 min, list tab, Host panel closed       | 74 calls, 282 kB (max of two runs)        | 93 calls, 338 kB       |

Per-operation ceilings are the baseline with headroom: calls `max(n + 1, ⌈1.25 n⌉)`, bytes `max(1.2 b, b + 2 kB)`
rounded up to a kB; `unlisted` is 2 calls and 16 kB. The scratch home is the default one (scripted model, no seeded
threads), so thread-list and thread-open bytes are far below a real home. The goals for a home with 200 threads and a
500-message thread: catalogs on an unchanged reload ≤ 10 kB, a cold thread open ≤ 150 kB, a reopen ≤ 5 kB with no list
call, archiving one thread ≤ 2 kB with no `threads.list`, a hidden tab with no periodic request, and `messages.list` p95
≤ 100 kB on the server. When a slice lowers a number, re-record and lower its
ceiling in the same revision.

## What a page asks or hears twice

```sh
node verification/bench/web-traffic/compare.ts run --checkout <dir> --label <name> --out <out> --runs 1 --threads 48 [--har <dir>]
node verification/bench/web-traffic/compare.ts repeats <out>/results.json
node verification/bench/web-traffic/compare.ts repeats <export.har>
```

`run` seeds a scratch home and walks the page through each case: opened cold, opened again, a long thread, five threads
switched, one streamed answer, a dropped connection, and quiet minutes with no agent (`idle`, `idle-thread`) or one that
works through one shell call after another (`idle-busy`). `repeats` then prints, per case and operation: the calls, how
many had an input already asked, the answers equal to one already received and their bytes, the answers "not modified",
the refused ones, the time waited, and what the repeated ids and message envelopes weigh. Run it on two checkouts for a
before and an after; counts and bytes hold on a busy host, times do not.

Chrome's HAR export (DevTools, Network, Export HAR) carries the WebSocket's messages with their text and time, not their
size on the wire or whether they were compressed. It also holds the login and every message: export one from a scratch
server only.

### What it found, 26 December 2026

A scratch server on m1-perso (M1, 10 cores) with 51 made-up threads, main at `2c947f2b40c`, one run each side, no
compression (the browser runs on the server's own machine, where it is off on purpose; a page from elsewhere gets it).
Measured, before and after the repairs below:

| case                                  | calls     | same input again | equal answers again (B) | refused | received (B)      |
| ------------------------------------- | --------- | ---------------- | ----------------------- | ------- | ----------------- |
| opened cold                           | 58 → 58   | 5 → 4            | 1,079 → 1,016           | 4 → 4   | 307,978 → 306,539 |
| opened again                          | 54 → 55   | 1 → 2            | 75,281 → 74,458         | 4 → 4   | 85,012 → 85,548   |
| a long thread opened                  | 62 → 57   | 6 → 2            | 1,185 → 931             | 5 → 5   | 46,226 → 45,512   |
| five threads switched                 | 277 → 250 | 48 → 33          | 13,697 → 6,414          | 25 → 15 | 71,925 → 60,855   |
| one streamed answer                   | 44 → 54   | 11 → 15          | 13,401 → 10,371         | 2 → 2   | 79,354 → 80,792   |
| connection dropped                    | 66 → 66   | 5 → 5            | 16,267 → 16,327         | 1 → 0   | 25,537 → 24,832   |
| five quiet minutes, one agent at work | 38 → 38   | 23 → 23          | 13,415 → 14,324         | 0 → 0   | 53,138 → 53,136   |

The streamed answer did not get worse from the repairs: a group of about six reads around the turn (`runs.get`,
`messages.list`, `host.processes`, `processes.list`…) comes in some recordings and not in others, on both sides. An earlier
pair had it before and not after (52 → 43 calls). What the repair removes there is the row below, the same in both pairs.

Repaired, largest first. Waiting is the sum the page waited for those answers in the recording before the repair, on a busy
host: an upper bound of the server's time, not a measured saving.

| repeat                                                                                        | saves                                          | waiting        | repair                                                                         |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------- | ------------------------------------------------------------------------------ |
| each running thread's events came twice to an open thread                                     | 8,165 B per answer, 1 stream per thread opened | none, a stream | small: the workstream banner follows the stream the thread page already has    |
| the Share button asked `sharing.status` for every thread                                      | 7,110 B and 5 calls per 5 switches             | 90 ms          | small: an answer younger than a minute is taken                                |
| `threads.access` and `presence.changed` asked for each thread although the server has neither | 3,260 B and 10 calls per 5 switches            | 222 ms         | small: the page remembers what a server does not have, until it connects again |
| `agents.list` asked again after a thread was marked as read                                   | 4 "not modified" answers per 5 switches        | 60 ms          | small: marking as read names what it changes                                   |
| a turn's subagents read twice when a thread opens                                             | 132 B and 1 call per 5 switches                | about 10 ms    | small: the second read waits for the first word of the watch                   |

Not repaired, with their size, in [the work list](../../../plans/work/web-sync-engine.md#what-the-page-still-asks-twice-2026-12-26-ask-3d8knvx3).
