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
