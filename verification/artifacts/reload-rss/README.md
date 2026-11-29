# Reload memory over a hundred generations and the bridge overhead (plans/17 LH4, PI2)

Measured 2026-11-29 15:46–15:56 CET on the fleet's 12-thread Linux box: `AMD Ryzen 5 2600` (6 cores / 12 threads),
Linux `6.18.65-1-cachyos-lts`, 15 GB RAM, Node 24.21.0, Python 3.14.10. **The box was not idle**: load average 10.5–24
across the runs, shared with two fleet workers at ~80 % CPU each, another executor's `vitest run` and the KDE indexer.
Every number below is therefore an upper bound; the dispersion and the ordering are the comparable part, exactly like the
LH3 rerun in [packages/language-host/README.md](../../../packages/language-host/README.md).

Why the numbers live here rather than in that README: `packages/language-host/README.md` is held by the H18 branch, and
the bench itself (`packages/language-host/bench/reload-rss.ts`, `packages/plugin-host/bench/bridge.ts`) is unchanged by
this order. Raw transcripts: [`reload-rss.log`](reload-rss.log), [`bridge.log`](bridge.log).

## LH4 — retained memory over 100 reloads

```sh
node --expose-gc packages/language-host/bench/reload-rss.ts <ts|isolated|lua|stdio|wasm> 100   # three runs per kind
```

Each reload writes a new plugin version carrying a 256 KiB payload. The bench reports heap + external after three forced
GCs; on top of that a 250 ms `/proc` sampler summed the RSS of the bench process and every descendant, so a child's own
memory is measured too (the bench's own number cannot see it).

| Kind                | Retained per reload (3 runs) | Process RSS before → after (3 runs) | Child processes                              |
| ------------------- | ---------------------------- | ----------------------------------- | -------------------------------------------- |
| hot TypeScript file | 532 KiB (36.1 → 88.0 MB)     | 159 → 275, 159 → 276, 157 → 272 MB  | none                                         |
| isolated TypeScript | 33–34 KiB (35.2 → 38.4 MB)   | 155 → 122, 154 → 116, 155 → 109 MB  | one `node --permission` child per generation |
| Lua                 | 153 KiB (52.4 → 67.3 MB)     | 159 → 169, 162 → 141, 167 → 148 MB  | none (wasmoon, in-process)                   |
| stdio (Python)      | 42–43 KiB (35.2 → 39.4 MB)   | 156 → 193, 155 → 174, 156 → 194 MB  | one `python3` child, ~16.7 MB                |
| WASM                | 29 KiB (38.8 → 41.6 MB)      | 162 → 197, 162 → 196, 162 → 196 MB  | none                                         |

1. **Only the hot TypeScript file grows without bound**, and it is the one number with no dispersion at all: 532 KiB per
   reload every run (53 MB of heap + external, 115 MB of RSS over 100 generations), because Node never unloads an ES
   module (plugin-host README, Open 1). It reproduces the 474 KiB measured on the M4 — 12 % higher, inside this box's
   overhead.
2. **An isolated plugin releases its generation.** 100 generations cost 3.2 MB of heap + external (33–34 KiB per reload)
   and the parent's RSS _fell_ (155 → 109–122 MB) after the warm-up generation was collected. The children live and die
   with their generation: a second after the bench exited, 0 `node --permission` children survived and no `.runtime` work
   directory was left behind.
3. **The tree holds at most two children.** `children RSS` over the run: p50 265 MB, p90 295 MB, max 305–308 MB, and 93–95 %
   of the 250 ms samples see exactly **two** children (never three; 4 samples see none, 13–15 see one). A retired child
   stops in the background (SIGTERM, up to a second, then SIGKILL) while the next generation's child has already spawned
   for make-before-break, and 100 back-to-back reloads arrive every ~0.8 s. Peak tree memory for one isolated plugin is
   therefore ~2 children (305 MB here, 2 × ~150 MB), bounded by the overlap, not by the generation count. Right before
   the process exited the tree fell back to the single live generation's child (155.6 MB).
4. **Lua retains 153 KiB per reload** — the documented wasmoon behaviour (language-host README, Open 4), unchanged at 100
   generations: a host reloading a Lua plugin a thousand times grows ~150 MB. `WASM` (29 KiB) and stdio Python
   (42–43 KiB) stay flat, history bookkeeping included.
5. **RSS above heap + external is real for WASM and TypeScript.** WASM's 29 KiB per reload is only 2.8 MB over the run,
   yet RSS rises 34 MB; the hot TypeScript file shows the same shape (+53 MB retained, +115 MB RSS). The per-generation
   figure is the honest leak, RSS the worst case: freed WASM and V8 pages are not returned to the OS under this allocator.

## PI2 — bridge overhead

See [packages/plugin-host/README.md](../../../packages/plugin-host/README.md#bridge-overhead) for the table and the
comparison with the Apple M4 run; the raw transcript of the seven runs is [`bridge.log`](bridge.log).

## Still owed (LH4's periodic column)

1. **No periodic check yet.** LH4 asks for a `verify:periodic` entry running `bench/reload-rss.ts <kind> 100` and failing
   above a set bound. These runs are a hand measurement, not that check, and no bound is set: the kinds that legitimately
   retain (hot TypeScript, Lua) and the kinds that must not (isolated, stdio, WASM) need different bounds, and a bound on
   a shared box would be a load average in disguise.
2. **An idle reference machine.** This box was not idle (load 10.5–24); the retained-per-reload figures held to the
   kilobyte across three runs, so they are load-insensitive, but a rerun on a quiet 12-core machine is what would let
   LH4's row quote one number instead of a range.
3. **A child's own heap beyond RSS.** `maxMemoryMb` caps it at 512 MB; nothing here measures a child's heap after a
   generation drains, only that the process is gone.
