# Slim CLI builds beside the full one

`node verification/bench/slim-distribution/measure.ts [--runs 9] [--surfaces core,minimal-distribution]` builds the full CLI
and each slim surface into a temporary folder, then starts `notre --version` and `notre --help` of both in turn. It prints
the wall time and the resident memory at exit, median and range. `tooling/composition/test/slim-distribution.system.test.ts`
holds the claims a busy machine cannot move: which of its files a start loads, and their bytes.

2026-12-23, cachyos (Linux, 12 threads, Node 24), 9 runs each, load 19 at the start and 17 at the end:

| command     | build                | wall ms, median (range) | resident KiB at exit, median (range) |
| ----------- | -------------------- | ----------------------- | ------------------------------------ |
| `--version` | core                 | 50 (46 to 92)           | 74088 (73764 to 74212)               |
| `--version` | full                 | 51 (46 to 60)           | 74164 (74032 to 74300)               |
| `--help`    | core                 | 232 (229 to 338)        | 108060 (107840 to 126012)            |
| `--help`    | full                 | 233 (225 to 374)        | 117672 (117076 to 135112)            |
| `--version` | minimal-distribution | 46 (41 to 52)           | 73988 (73832 to 74244)               |
| `--version` | full                 | 44 (42 to 54)           | 74048 (73728 to 74280)               |
| `--help`    | minimal-distribution | 241 (222 to 346)        | 116808 (116616 to 134584)            |
| `--help`    | full                 | 234 (215 to 244)        | 117696 (117036 to 117904)            |

No difference in time shows here: the ranges overlap on every row.
