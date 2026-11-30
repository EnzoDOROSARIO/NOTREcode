# worker-freshness fixture

The scratch graph `deploy/test/worker-freshness.test.ts` bundles. It is written by the test into a temporary directory
(`makeTempDirectoryScoped`), not checked in as files, because the case edits one of them mid-test: a checked-in module
would have to be mutated in the working copy, and the edit is part of the claim.

Two modules, the smallest graph that shows what freshness has to notice:

```ts
// entry.ts
import { label } from './label.ts'
export const name = label
```

```ts
// label.ts — the only byte the bundle's content depends on
export const label = 'LABEL_ONE'
```

`LABEL_ONE` and `LABEL_TWO` are the same length, so switching one for the other changes the imported module's content
without changing its size. The test then restores the module's mtime through `FileSystem.utimes` (both the pre-edit and
the restored timestamp are written the same way, so the double reads back identically). That pair — same size, same
mtime, different content — is what a checkout that restores timestamps leaves behind, and what a `stat`-based freshness
check cannot see: the stale bundle keeps `LABEL_ONE` and the edit never reaches the output.

## Reproducing the stale reuse

Point `fingerprint` back at `stat` and drop the content read (`[file, mtimeMs, size]` as the manifest entry, compared
on mtime and size as `main` did), and the second `ensureWorker` after the restored-mtime edit returns
`{ reused: true }` with the old literal still in the bundle. The test fails on exactly that assertion:

```
AssertionError: a restored timestamp must not reuse the bundle the edit made stale: expected true to be false
```

## What the test asserts, in order

1. The first `ensureWorker` builds into the scratch `worker.js` and records `worker.inputs.json` beside it.
2. A second `ensureWorker` with no edit reuses it: `reused: true`, `milliseconds: 0`, same byte count.
3. An equal-length edit plus a restored mtime rebuilds, and the bundle carries the new literal and not the old one.
4. A bundle overwritten with foreign content is not reused, whatever the sources say: the bundle's own content is an
   input too.

Nothing here starts workerd, deploys a Worker, or touches `deploy/dist` or its manifest; the custom entry, bundle and
manifest paths keep all four cases inside one scratch directory.

## What the content identity costs

Freshness used to `stat` each recorded path and read only the bundle (for the reported gzipped size). It now reads every
recorded file, so a warm reuse pays for bytes it never paid for before. The numbers below are what that costs; there is
no win to report, and none is claimed. Nothing here is asserted in the test: a speed claim lives in a measurement, not
in a timing assertion.

Measured on this worktree's machine, `node v24.22.3`, 16 cores, load average 13.05 / 15.16 / 14.25 during the runs, page
cache warm (the bundle was built in the same process), medians of 3 consecutive runs. "Before" replays the former warm
path exactly: read and decode the manifest, `stat` every recorded path, then `readFile` the bundle and gzip it for the
reported sizes. "After" is one warm `ensureWorker` — manifest read, content identity of every recorded file, the bundle's
identity and its streamed gzip size.

| ledger                                      | paths | bytes held by those paths | bytes read         | wall (median)        | CPU (median)         |
| ------------------------------------------- | ----- | ------------------------- | ------------------ | -------------------- | -------------------- |
| scratch fixture (this graph)                | 3     | 295 B                     | the bundle → all 3 | 1.7–2.1 → 4.1–4.8 ms | 2.0–2.5 → 5.0–6.0 ms |
| real graph (`deploy/src/worker.ts`, minify) | 400   | 8.65 MB                   | 0.59 → 8.65 MB     | 31–37 → 135–167 ms   | 40–51 → 203–239 ms   |

The real graph is the one that matters: 399 modules, a 590,925-byte bundle (190,964 bytes gzipped — the streamed
`CompressionStream` returns the same number the old whole-file `Blob` did). One `ensureWorker` per process pays roughly
100–130 ms more wall time on it, against a 350–950 ms rebuild it exists to avoid.

Reads stay bounded rather than growing with the file: a module of at most 256 KiB is one `readFile`, anything larger is
read as 256 KiB chunks folded into one digest each, and the bundle's gzip size streams instead of being buffered whole.

Two things already paid for in the figures: reading a module that fits the chunk in one call, and building the digest
layer once per `ensureWorker` instead of once per file. Before either, the 400-file pass measured 316 ms wall / 536 ms
CPU; with both, 164 ms / 231 ms. Reading the whole graph is still the cost of the change, and it is the price of not
trusting a timestamp.
