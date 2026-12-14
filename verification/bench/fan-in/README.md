# G15's static fan-in against what unit files actually load

G15 counts a literal `import('./x')` as an edge: the builtin loader table, the CLI's contract table and the web/TUI
registries are written that way, so an app that boots runs them, and every module they name can load in a unit file that
boots. The obvious alternative is to drop those edges (only value imports and re-exports), which makes the plateau
disappear: measured on 2026-12-14 (2,359 unit files), `packages/runtime-contracts/src/usage.ts` falls from 870 (36.9 %) to 703
(29.8 %), `plugins/leftovers/src/reason.ts` from 700 to 21, and the mean closure from 307.7 to 123.8 modules per file.

This bench asks whether that smaller graph is also the truer one. It is not: the eager graph misses what booting tests
really load. G15 keeps counting literal `import()` edges.

## Method

Twenty unit files across `apps/`, `packages/`, `plugins/` and `tooling/`, recorded with Vitest's own dependency record,
each in its own module graph (`--isolate`, since `vitest.config.ts` shares one graph per worker otherwise):

```sh
./node_modules/.bin/vitest run --project unit --isolate \
  $(tr '\n' ' ' < verification/bench/fan-in/sample-files.txt) --experimental.recordDependencies
node verification/bench/fan-in/measure.ts   # reads the record, prints both models
```

The record holds, per file, every module the run loaded. For each file the bench computes the static closure under both
models and counts:

- **over-claim**: the graph claims the file loads a module, the run did not load it (a lazy path the test never takes);
- **under-claim**: the run loaded a module the graph missed (a dynamic import the test executed, or a specifier the
  resolver could not follow).

Only `.ts`/`.tsx` modules under the source roots are compared; `node_modules` and data files are out of both sides.

## Result (M4, 2026-12-14, main@origin with the portable-barrel fix)

9,114 modules recorded across the 20 files.

| Model                                 | over-claims | under-claims |
| ------------------------------------- | ----------- | ------------ |
| today (literal `import()` is an edge) | 4,245       | 3,239        |
| `lazy: false` (value imports only)    | 11          | **5,265**    |

Per-file, the eager model is exact on focused tests (`badge-cache`, `actions`, `usage`, `inspector`: 0/0) and blind on
the ones that boot an app: `config-thread` 0/686, `screen-traces` 0/736, `config` 0/737, `backlog` 0/698. Those files
really load ~1,000 modules each through the loader tables. Today's model pays for them with over-claims (up to 838 on
`ops-ids`, which imports the contract table without booting it) but keeps them in view.

For the modules G15 boards on: `usage.ts` recorded in 11 of 20 files (today claims 14, eager 11), `reason.ts` recorded in
10 (today 14, eager 3), `kernel/operation.ts` in 19 (both 19). Neither model is right; eager-only would let a module that
every boot loads sit at 3 of 20.

## What this means for G15

- Keeping literal `import()` edges is deliberate: the guard is an upper bound on what a booting unit file can load, and a
  hub it boards is one a change to really can invalidate for every booting test.
- The cost is meanness on tests that import a table without booting it (`.gen.ts` tables, registries). Those are the
  over-claims, and they are what puts builtin plugin modules on the 25 % plateau.
- Neither model tracks the recorded graph closely enough to gate on it, so the recorded map stays the selector's and the
  advisory report's input, as `plans/09-decisions.md` decided.
- The hovering problem at the 37 % line is the board's hysteresis, not the graph: see the G15 section of
  `tooling/composition/README.md`.
