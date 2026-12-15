# Code-mode prestart: a cold sandbox against a pre-started one

`codemode.prestart` (off by default) keeps one sandbox child started and idle, so the next `codemode.run` skips the
`node --permission` boot that [verification/bench/codemode-spawn](../codemode-spawn/README.md) measured at ≈90 ms. `main.ts` runs
`return 1` (or, with `--workload agent`, a program making ten `files.read` calls) through the same `makeSandbox` the
operation uses, with prestart off and on, and samples the idle child.

```bash
node verification/bench/codemode-prestart/main.ts                       # 20 programs per row, 2 warmup, 500 ms gap
node verification/bench/codemode-prestart/main.ts --runs 50 --gap-ms 1000 --json
node verification/bench/codemode-prestart/main.ts --backend psychoscript --workload agent --runs 50 --warmup 3 --gap-ms 1000
```

## Rows

1. `cold`: prestart off; the child is spawned for the program.
2. `prestarted`: prestart on; before each program the bench waits for the refill and then `--gap-ms`. The gap stands in
   for the model's turn between two programs, which takes seconds; without it the claimed child may still be booting.
3. `back-to-back`: prestart on, no wait: a burst of programs gets a child that is still booting, or none.
4. `idle child`: the waiting child, one sample per second (`footprint` on macOS, RSS everywhere; Linux has no
   footprint and prints 0, so read PSS from `/proc/<pid>/smaps_rollup`).

The N=50 rerun on this Mac and on the Linux box, both workloads and both backends, and the decision to turn the
setting off, are in [plugins/codemode/README.md](../../../plugins/codemode/README.md#pre-started-sandbox-with-and-without-2026-12-05).

## The numbers

Host: **Apple M4, 24 GB, macOS 27.2, Node 24.11.1**, the owner's working machine under load (load average 17–24), so
read the spread. Two runs back to back, 2026-12-05:

| row          | run 1 median (p95)           | run 2 median (p95)           |
| ------------ | ---------------------------- | ---------------------------- |
| cold         | 134.8 ms (178.5)             | 92.9 ms (168.4)              |
| prestarted   | 13.3 ms (35.0)               | 7.8 ms (16.6)                |
| back-to-back | 21.1 ms (167.5)              | 17.9 ms (85.5)               |
| idle child   | 35 MB footprint, 75.5 MB RSS | 39 MB footprint, 78.6 MB RSS |

Run 2, verbatim:

```text
darwin/arm64, Node 24.11.1, load average 17.82, 18.16, 13.32: 20 programs per row, 2 warmup, 500 ms gap
cold          median 92.9 ms   p95 168.4   min 81.5   max 195.6
prestarted    median 7.8 ms   p95 16.6   min 4.4   max 30.8
back-to-back  median 17.9 ms   p95 85.5   min 3.4   max 87.9
idle child    footprint median 39 MB (min 39, max 39)   RSS median 78.6 MB (min 66.3, max 78.6), 5 samples
```

## The psychoscript backend

`--backend psychoscript` runs the same rows with the interpreter inside the child (`codemode.backend`). The child
imports psychoscript and runs one throwaway program through the prelude when it starts, so a pre-started child has paid
both before its program arrives; a cold child pays them inside the program's time. Same machine, load average 24–28:

| row          | 500 ms gap, median (p95)      | 2000 ms gap, median (p95)  |
| ------------ | ----------------------------- | -------------------------- |
| cold         | 619.7 ms (1063.7)             | 545.1 ms (1736.8)          |
| prestarted   | 19.7 ms (145.4)               | 28.5 ms (35.7)             |
| back-to-back | 450.0 ms (1386.5)             | 634.8 ms (1109.6)          |
| idle child   | 61 MB footprint, 103.4 MB RSS | 59 MB footprint, 89 MB RSS |

Before the boot-time warm-up run, `prestarted` was 116.1 ms median (500 ms gap) and 136.0 ms (2000 ms gap): the first
run in a fresh process compiles psychoscript's own code. Read it as: psychoscript wants `codemode.prestart` on, and
then a program costs about what it costs on the `process` backend, for ≈15–20 MB more idle memory. At a 500 ms gap
under this load the refill (boot + import + warm-up) does not always finish, which the p95 shows.

## Reading it

1. A pre-started program skips the boot: ≈90–135 ms → ≈8–13 ms median on this machine. What is left is the start
   line, the V8 context and the `done` line.
2. The cost is one idle Node process, ≈35–39 MB footprint (≈75–79 MB RSS), for as long as code mode is loaded.
3. A burst does not wait on the slot: a program that finds no ready child spawns cold, so `back-to-back`'s p95 is the
   cold number. A pool larger than one is deferred until a bench shows concurrent programs paying it
   ([plans/31](../../../plans/31-deferred.md)).
4. The default stays off (2026-12-05): an eval of five real tasks on DeepSeek Flash, with and without the pre-started
   child, showed no difference a turn of 30–160 s could see; the tables are in the codemode README.
