# Code-mode spawn cost: what a program costs to start here

[plans/17 E2](../../../plans/17-verification-debt.md) claims a code-mode program costs ~100–150 ms to start, because
`plugins/codemode/src/sandbox.ts` gives every program its own `node --permission` child. This folder is the measurement
that claim needs: `main.ts` runs trivial programs through the same `makeSandbox` the `codemode.run` operation uses, one
process each, and reports spawn → first output.

```bash
node verification/bench/codemode-spawn/main.ts                 # 20 programs, 2 warmup runs not counted
node verification/bench/codemode-spawn/main.ts --runs 50 --json
```

## What "spawn → first output" is here

The program is `return 1`: no `api` call, no import, nothing but the wrapper. The child answers in one line — its `done`
message — so the time until that line arrives is the spawn cost and the program's whole run at once, and the two cannot
be separated in this number. `plugins/codemode/bench/spawn.ts` does separate them (spawn-ready, the empty program, one
`api` call, a 100 ms busy loop, and the launch minus its own spawn-ready), and is the row to quote when the question is
"how much of this is the child's boot".

Two warmup launches run before the counted ones. They are not part of the claim — the first `node` start after a
checkout or a rebuild is slower because the runner is not yet in the page cache — and discarding them is what makes the
spread below narrow enough to compare.

## The numbers

Host: **Apple M1 Pro, 10 cores, 16 GB, macOS 26.5.1 (build 25F80), Node 24.21.0** (fnm/Nix `nodejs-slim`), load average
3.66 at the first run — this Mac, not a quiet box.

| run                  | programs | median | p95 | mean | min | max |
| -------------------- | -------- | ------ | --- | ---- | --- | --- |
| first (`2026-11-30`) | 20       | 90 ms  | 92  | 90   | 89  | 93  |
| rerun, same session  | 20       | 91 ms  | 93  | 91   | 88  | 93  |

Every sample lands in 88–93 ms: a 5 ms spread across 40 launches, and 1–2 ms between the two runs' medians. The number
is the machine and the warm page cache, so read it as "≈90 ms on this laptop", not as a constant.

Run one, verbatim:

```text
darwin/arm64, Node 24.21.0: 20 trivial programs, 2 warmup runs not counted
spawn → first output   median 90 ms   p95 92 ms   mean 90 ms   min 89   max 93
samples (ms): 90 91 90 91 91 89 89 91 91 89 91 90 90 93 92 92 90 91 90 90
```

## Reading it against plans/17 E2

The plugin's own bench, run on this Mac a minute after the two runs above (`node plugins/codemode/bench/spawn.ts 20`),
splits the same cost:

```text
spawn-ready (spawn, then exit, no program)       median   90 ms   p95   93 ms   min 89   max 94
launch of an empty program (spawn → done)        median   90 ms   p95   93 ms   min 89   max 93
launch of a program making one api call          median   91 ms   p95   94 ms   min 89   max 96
launch of a program busy-looping 100 ms          median  190 ms   p95  193 ms   min 188   max 197
the empty program alone (launch − its own spawn-ready) median    0 ms   p95    3 ms   min -4   max 3
```

Two things follow. The 90 ms is entirely the child's boot: the empty program costs nothing on top of spawn-ready, and a
100 ms busy loop moves the launch by exactly 100 ms, so the split is real and there is no hidden per-program cost. And
the process is what a reader pays for: an in-process program would be a couple of milliseconds, not ninety.

Against E2's "~100–150 ms": today's 90–91 ms is inside the same order and a little under the range. The range is not
wrong — it is a machine and a page cache, not a constant. [plugins/codemode/README.md](../../../plugins/codemode/README.md)
records 132–186 ms for the same script on its Linux box, and its "Measured" section quotes 160–190 ms of boot from an
earlier day on a loaded machine; neither is reproducible as a constant, which is why the host line above is part of the
number. Nothing in any of these rows suggests a cheaper launch short of reusing the child, which the plugin README
rejects on isolation grounds.

## Limits

- No test asserts on any of this (AGENTS.md "Performance: measure first"): `main.ts` is a script, and a slow CI worker
  would make it red without a regression.
- One machine, one runtime: the number moves with the Node build, the page cache and the load. Record the load when you
  quote it.
- Warm, not cold, in the file sense: the 90 ms is after two warmup launches of the same runner file.

With `codemode.prestart` on, a program skips this boot: [verification/bench/codemode-prestart](../codemode-prestart/README.md) has the
before/after numbers and the idle child's memory.
