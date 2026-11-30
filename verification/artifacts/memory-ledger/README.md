# Memory ledger on the Mac (`memory/ledger`, MEM1)

Run on 2026-11-29, 13:14–13:24 UTC, in the `gh11-memory-ledger` worktree off `main@origin` `4634eaf0`, on
`MacBookPro18,1` (Apple M1 Pro, 16 GB, macOS 26.5.1, Node 24.21.0, Bun 1.4.2, machine key
`MacBookPro18,1-16gb-darwin-arm64`).

A second attempt on 2026-11-30, in another worktree, is in [`2026-11-30-recheck.md`](2026-11-30-recheck.md): it
reaches the same verdict and names the one-line fix that would let this machine record a baseline.

**Verdict: the check skipped both times** — the committed `bench/memory/results/ledger.jsonl` holds no entry for this
machine — so MEM1 is not proven here. A skip is not evidence (`verification/README.md`): what it proves is that the
machine requirement is met and the baseline is not, and that is where the next step starts, not a pass.

The footprints below are what the same measurement the check runs internally produced here, kept because a skip discards
its numbers: the check builds into a temp dir, measures, finds no baseline and returns without a row.

## What ran

| #   | Command                                                          | Started (UTC) | Duration   | Load1 before → after     | Status    |
| --- | ---------------------------------------------------------------- | ------------- | ---------- | ------------------------ | --------- |
| 1   | `node verification/src/main.ts --only memory/ledger --out …`     | 13:14:31      | 2 m 30.9 s | 20.22 → 21.75            | skipped   |
| 2   | the same, a second time                                          | 13:17:07      | 2 m 29.7 s | 22.19 → 27.07            | skipped   |
| 3   | `node bench/memory/run.ts --dist /tmp/h11/dist --runs 1 --out …` | 13:19:39      | 2 m 21.5 s | 26.66 (recorded) → 19.84 | 8 entries |
| 4   | the same, a second time                                          | 13:22:11      | 2 m 21.8 s | 20.01 (recorded) → 7.80  | 8 entries |

Runs 1–2 are the two passes the check itself makes possible; both completed in 150 s inside the runner's 300 s bound.
Runs 3–4 are `apps/cli/build.ts --out-dir /tmp/h11/dist --no-binaries` (6.3 s) followed by the bench at the same
`--runs 1` a check pass uses, so the two columns below are the working copy measured the check's own way.

The load averages are the run's own `load1`, read from `sysctl vm.loadavg` at the end of the bench; the Mac carried
other work throughout (5 users, load 7.8–27.1), which is the "current" row's context and nothing more: no threshold was
touched.

## What the check said

Both reports carry the same row (`check-run-1/`, `check-run-2/`):

| Check           | Status  | Cost | Ledger | Detail                                                                                              |
| --------------- | ------- | ---- | ------ | --------------------------------------------------------------------------------------------------- |
| `memory/ledger` | skipped | none | MEM1   | the ledger has no entry for this machine yet; run `node bench/memory/run.ts --runs 5 --record` here |

## Footprints on this machine

`phys_footprint` median, MB, one pass per column; the baseline is the newest ledger entry for the same machine, scenario
and variant at a different commit, which is what `compare-pass-*.txt` prints as `new`.

| Scenario               | Pass 1 | Pass 2 | Pass 2 − pass 1 | Ledger baseline | Rule (> 10 % and > 5 MB) |
| ---------------------- | ------ | ------ | --------------- | --------------- | ------------------------ |
| `oneshot.version`      | 14.0   | 13.8   | −0.2            | new             | not comparable           |
| `oneshot.threads-list` | 112.0  | 111.4  | −0.6            | new             | not comparable           |
| `repl.idle`            | 111.0  | 110.0  | −1.0            | new             | not comparable           |
| `repl.turn`            | 129.1  | 142.5  | +13.4 (+10.4 %) | new             | not comparable           |
| `serve.idle`           | 111.0  | 111.0  | 0.0             | new             | not comparable           |
| `serve.turns-3`        | 145.5  | 147.5  | +2.0 (+1.4 %)   | new             | not comparable           |
| `serve.turns-10`       | 158.5  | 159.5  | +1.0 (+0.6 %)   | new             | not comparable           |
| `serve.after`          | 100.0  | 96.0   | −4.0            | new             | not comparable           |

`compare.ts` exits 0 on both passes for the empty reason: every row is `new`, and a row without a baseline is proven
neither way. The committed ledger's only machine is `Mac16,1-24gb-darwin-arm64` (Apple M4, 24 GB, recorded 2026-11-26);
its medians are therefore not a previous commit of this one and no delta is shown against them.

## What this says

1. **MEM1 has no passing run recorded anywhere yet.** The ledger holds one machine, and this run measured a second. Until
   a baseline exists for a machine, `memory/ledger` skips there: a fleet laptop baseline has to be recorded once
   (`node bench/memory/run.ts --runs 5 --record`) before the check can fail or pass on it.
2. **The one-pass noise on this hardware reaches the rule's own floors.** `repl.turn` moved +13.4 MB / +10.4 % between two
   passes three minutes apart, at load 20–27: that is over both bounds of the regression rule, on unchanged code. It is
   not a regression (both readings are the same build), it is why the ledger keeps five-run medians and why the check
   re-measures a flagged row before failing.
3. **`commit` is empty in both passes.** `bench/memory/run.ts` reads the revision from `jj log`, and this worktree is a
   plain `git` worktree (`Error: There is no jj repo in "."`), so the field fell back to `""`. A `--record` from here
   would append entries that do not say which revision they measured — record a baseline from a jj workspace.
4. **The numbers are a loaded machine's.** `repl.idle` at 111 MB against the M4's 68 MB is a different model, memory size
   and load, and is not a comparison: the ledger promises per-machine deltas only.

## Reproduce

```sh
node apps/cli/build.ts --out-dir /tmp/h11/dist --no-binaries        # 6.3 s
uptime                                                             # note the load before each pass
node verification/src/main.ts --only memory/ledger --out /tmp/h11/run1 --json   # 150 s, skips on this machine
node bench/memory/run.ts --dist /tmp/h11/dist --runs 1 --out /tmp/h11/bench1.jsonl
node bench/memory/compare.ts --candidate /tmp/h11/bench1.jsonl      # every row `new`, exit 0
```

## Files

| File                               | What it is                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| `check-run-1/2026-11-29.{json,md}` | The periodic runner's report for the first pass: `skipped`, with its reason.      |
| `check-run-2/2026-11-29.{json,md}` | The same for the second pass, 2 m 36 s later.                                     |
| `bench-pass-1.jsonl`               | The eight ledger-format entries of pass 1, `commit` empty, `dirty` true.          |
| `bench-pass-2.jsonl`               | The same for pass 2.                                                              |
| `compare-pass-1.txt`               | `compare.ts` over pass 1 against the committed ledger: 8 rows, all `new`, exit 0. |
| `compare-pass-2.txt`               | The same for pass 2.                                                              |
