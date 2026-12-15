CLI measurements prime the per-project exposed manifest with `threads list` before timing; cold runs refer to the compile cache, not the manifest.

## What `--optimize-for-size` and `--lite-mode` buy an idle REPL (2026-11-30, plans/17 T9)

Apple M1 Pro (10 cores, 16 GB), macOS, Node 24.21.0; the bundle built by `node apps/cli/build.ts --out-dir
/tmp/notre-perf-budgets-2026-11-25/dist`; 20 runs per row, `node verification/bench/perf-budgets-2026-11-25/rss.ts 20` with
`NOTRE_PERF_NODE_FLAGS` holding that row's extra flags, so every row is the shipped line plus one candidate. Load average
3.9–24 across the memory rows (other worktrees on this Mac) and 3.9–4.4 across the latency rows. Latency is
`comma hyperfine --warmup 5 --runs 20` on `node --max-semi-space-size=2 <flags> <dist>/notre.mjs threads list --json`
against the same scratch home and project the bench uses.

| Node flags after the shebang's `--max-semi-space-size=2` | Idle `phys_footprint` (20 runs, min–max) | Idle RSS | `notre threads list` peak footprint (min–max) | `notre threads list` wall (mean ± σ) | Δ latency |
| -------------------------------------------------------- | ---------------------------------------- | -------- | --------------------------------------------- | ------------------------------------ | --------- |
| — (what ships)                                           | 100 MB (98–113)                          | 139 MB   | 73.4 MB (72.4–74.7)                           | 300.1 ± 18.8 ms                      | —         |
| `--optimize-for-size`                                    | 97 MB (94–112)                           | 137 MB   | 71.8 MB (70.2–107)                            | 331.6 ± 4.0 ms                       | +10.5 %   |
| `--lite-mode`                                            | 93 MB (91–102)                           | 125 MB   | 72.9 MB (69.2–103)                            | 349.1 ± 11.9 ms                      | +16.3 %   |
| `--optimize-for-size --lite-mode`                        | 93 MB (90–104)                           | 126 MB   | 70.6 MB (68.8–102)                            | 345.1 ± 9.5 ms                       | +15.0 %   |

**Verdict: neither flag earns the shebang, so line 1 of `apps/cli/src/main.ts` is unchanged.** The bar was ≥ 10 MB of idle
footprint at ≤ 5 % more latency: the best cut is 7 MB (`--lite-mode`, alone or with `--optimize-for-size`) for 15–16 %
more on `threads list`, and `--optimize-for-size` alone saves 3 MB. `--lite-mode` is also the one flag that moves RSS
(139 → 125 MB), which no budget reads. The rerun of the winning row (`NOTRE_PERF_NODE_FLAGS=--lite-mode`, 20 fresh runs on
the same build) landed where the first did: 93.5 MB (91–103) idle, 126 MB RSS. A run under load 24 put every row 15–20 %
above its quiet number and a second one under load 58 was unusable, which is why the latency rows above are the pair
measured at load 3.9–4.4.

The absolute idle numbers are this scenario's, not the budget row's: `rss.ts` idles `notre --profile minimal repl`, and
`--profile minimal` now names a profile instead of the retired minimal plugin set, so it boots the full built-in set and
reads 100 MB where [plans/03](../../../plans/03-harness.md#performance-budgets) records 62 MB for a plain `notre repl`. The
deltas are what the flag question needs (one scenario, one build, one machine), and comparing flags this way is why
`NOTRE_PERF_NODE_FLAGS` exists; the scenario label itself is a separate debt.
