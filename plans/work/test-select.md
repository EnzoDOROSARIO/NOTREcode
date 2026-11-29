> Status (2026-11-29, revised): **Decided.** The static first pass builds on `@astahmer/module-graph` (oxc-based, the owner's, measured equal to `vitest related`); the runtime record stays the precision layer, with one borrowed idea (record every file a test unit reads, not only the source it executes). Nothing lands from this plan yet; the runtime prototype it reviews lives on the `p4-test-select` branch, which is not on this line.

# Plan: test selection — which tool it builds on

The owner asked whether maocode's runtime-coverage prototype should instead or alongside use `weave`, the other `ataraxy-labs` repos (`land` included), `modviz`, `module-graph`, tree-sitter, oxc, Vitest `related`/`--changed`, Nx/Turborepo affected graphs or Jest `findRelatedTests`. The rows are in [plans/15 § test selection](../15-inspiration.md#test-selection-2026-11-29); this page holds the measurements and the recommendation.

Read [AGENTS.md](../../AGENTS.md) and [PRINCIPLES.md](../../PRINCIPLES.md) first. `node --run <script>`, never `pnpm run`. No `node:*` anywhere, `tooling/` included: a selector written there takes `FileSystem` and `Path` from `effect`.

## 1. What the prototype already does

Per the owner's description, not read here: a Vitest setup hook records which source files each test file executes with V8 coverage, and a change selects the tests whose record touches the changed file, with a full run for config, lockfile, data files and new files.

Two gaps that decide the question:

1. **The record is source-file shaped.** A test that reads `apps/cli/artifacts/help-tiers.txt`, a fixture, a lockfile or a `.json` plugin manifest records no edge to it, so a change to that file selects nothing and only the full-run fallback saves it. Static import graphs have the same hole (measured below: `0` tests).
2. **An in-process hook cannot see a child process.** `apps/cli/test/repl-exit-pty.system.test.ts` drives the CLI through a real terminal (`spawnPty`) and a daemon (`spawnDaemon`); whatever those processes read or execute is invisible to the parent's V8 coverage. `NODE_V8_COVERAGE` reaches a spawned child automatically, so the dumps have to be merged into the unit that spawned them.

## 2. Measured evidence

Same checkout, 2026-11-29, macOS arm64, Node 24.11.1, `oxc-parser` 0.148.0, `vitest` 5.1.1. The static graph is a throwaway script (`/tmp/testsel/static-graph.mjs`, ~180 lines) that parses every workspace `.ts`/`.tsx` with the pinned `oxc-parser`, resolves relative specifiers plus each workspace package's `exports` map, and walks the reverse closure of a changed file. 3 174 source files, 11 477 edges, 26 specifiers unresolved (0.2 %, mostly `yumcss:css` and one package subpath), 1 193 test files in the repo.

| Change | Static graph: tests selected | Static graph: time | `vitest related`: same change |
| --- | --- | --- | --- |
| `apps/cli/src/commands/{chat,headless}.ts`, `apps/cli/src/{repl-loop,turn-render}.ts` (the 4 source files of commit `vxqyussy`) | 162 of 1 193 (13.6 %), 173 files affected | 2.4 s cold, closure 2 ms | 163 test files, 3 m 17 s wall (it runs them; 6 red, all PTY/system suites, unattributed) |
| `packages/kernel/src/boundary.ts` | 928 of 1 193 (77.8 %) | 4.7 s | not run |
| `plugins/memory/src/store.ts` | 242 of 1 193 (20.3 %) | 3.9 s | not run |
| `apps/web/src/web/main.ts` | 11 of 1 193 (0.9 %) | 3.3 s | not run |
| `apps/cli/artifacts/help-tiers.txt` (data file the last commit changed) | 0 | — | 0 (no import edge either) |
| `vitest.config.ts` | 0 | — | 0 |
| a source file that does not exist yet | 0, seed reported missing | — | 0 |

Revision, after the owner pointed at the oxc-based `@astahmer/module-graph`. `0.14.4` from npm, every one of the 1 208 test files as an entrypoint, the workspace's `@maocode/*` package names in `external.include`, the five source files of commit `98163256` (`apps/cli/src/{notices,runtime}.ts`, `packages/kernel/src/{index,notices}.ts`, `plugins/triggers/src/plugin.ts`):

| Selector | Tests selected | Time |
| --- | --- | --- |
| `@astahmer/module-graph` 0.14.4 + a 15-line reverse closure | 928 (3 031 modules, 0 unresolved) | 2.0 s graph, 1 ms closure |
| same, `external.ignore: true` | 169 (drops every `@maocode/*` edge) | 1.3 s |
| `vitest related … --run` | 929 | 9 m 13 s (runs them; teardown then failed on other runs' leaked homes) |

The one difference, `plugins/inbox/test/categories.test.ts`, reaches the kernel only through `import { type … } from './contracts.ts'`; module-graph skips type-only edges by default, which is the right answer for a runtime selection. `modviz` carries a fork of the same graph with a worker parse pool, but its package is 12.8 MB of UI dependencies and its `./modgraph` export points at a file the tarball does not ship.

Three conclusions:

1. **A correct static graph and `vitest related` select the same set.** `vitest related` is Vitest's own reverse import walk; on the same change it answered 163 against the graph's 162. Neither is more precise, and neither sees data files, config or new files.
2. **Dynamic imports and loader tables are not what a static graph misses.** They are what makes it over-select: `apps/cli/src/cli.ts` reaches every command through `() => import('./commands/x.ts')`, so one changed command selects all 161 CLI tests that boot `src/cli.ts` through `test/harness.ts`. My first run missed those edges through an AST-walk bug and answered 2; the loader table is visible to a graph that follows `ImportExpression`.
3. **The precision the owner wants costs a record run, not a dependency.** 13.6 % on a CLI change is the static floor; 77.8 % on `packages/kernel` is the ceiling of "select everything that imports it". Only a per-test record of what actually executed (or read) separates them.

## 3. Recommendation

Sequence:

1. **Static graph through `@astahmer/module-graph`, first pass.** New `tooling/test-select/` wraps `createModuleGraph` (every test file an entrypoint, `@maocode/*` in `external.include`, type-only edges off) plus the reverse closure, one cached edge set keyed by content hash, one command that prints the selected test files as JSON and a `--run` that hands them to `vitest`. Pinned exact in the `catalog:`; the wrapper imports no `node:*`. Upstream first, in the owner's repo: an unresolved specifier must fail or be reported instead of `console.error` and continue; `oxc-parser` bumped to the workspace's 0.148.0; modviz's parse pool moved into the package. It is the fallback when no record exists and the cheap answer on a fresh clone or in CI after a cache miss.
2. **Runtime record, precision layer.** Keep the prototype's per-test-file map, and widen what it records from *executed source files* to *files touched*, borrowing land's recorded-reads mechanism by intent (see `TS3`): the Vitest setup hook records the coverage report it already reads, plus a read set for the unit's own process, and the CLI passes `NODE_V8_COVERAGE` into the children a test spawns so their executed files land in the same unit. A unit is only carried when every recorded file is unchanged.
3. **Full run** for a config, lockfile, `vitest.config.ts`, a new or deleted file, or a changed file no unit recorded — the same three cases measured above at 0.

Selection is an operation (`tests.select`), not a script only: the CLI, an agent tool and CI all read the same answer, per golden rule 3. Off by default until a measurement shows it pays: a selector that silently under-selects is worse than the full suite.

## 4. Acceptance

1. On commit `98163256` the static pass selects `vitest related`'s set minus type-only reaches (928), in under 5 s cold and under 100 ms warm, and an unresolved specifier fails the command.
2. A change to `apps/cli/artifacts/help-tiers.txt` selects `apps/cli/test/help-tiers.test.ts` once the runtime record exists, and the static pass reports 0 and says the full run is needed.
3. A change to a command reached only through a loader table selects only the units whose record says they executed it — the number the prototype is measuring on `p4-test-select`.
4. A new file, a config change and a lockfile change each force the full run in a test that fails if they do not.

## 5. Risks and open decisions

1. **Under-selection is silent.** A carried test that should have run passes CI green. Both layers need the refusal path above, and land's own answer is worth copying: a unit is never carried after it failed, and never carried when the recorder could not see everything it did.
2. **Cache invalidation.** The static graph's cache and the runtime record must key on content hash, not mtime, or a rebase carries a stale answer.
3. **Open:** whether the runtime record lives in the repo, in the result cache (`VISION` 30) or in a per-machine store.
4. **Open:** whether the record covers `plugins/*` at all, given a plugin loaded at runtime is reached by no test's import graph but by the plugin loader's own directory scan.
