> Status (2026-11-30, re-decided on measurements): **Decided.** Reuse Vitest: its own `experimental.recordDependencies` is the runtime map, and its `--changed` walk is the fallback for a file with no record. [bench/test-select](../../bench/test-select/README.md) planted a regression in ten real commits and scored five selectors against single-file-verified ground truth: the Vitest record caught every catchable bug with no false-safe, picked a median of 116 files against 296, and answered in under a second. `@astahmer/module-graph`, land run as-is and the §6 combo added nothing over it on these commits, so §3–§6 below are superseded; their open ideas (data-file reads, function-level carry) wait for a measured miss. Earlier status (2026-11-29): static pass on module-graph, runtime record on land's look model.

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
| same, `external.ignore: true` | 184 (drops every `@maocode/*` edge; 169 for the busiest single file) | 1.3 s |
| `vitest related … --run` | 929 | 9 m 13 s (runs them; teardown then failed on other runs' leaked homes) |

The one difference, `plugins/inbox/test/categories.test.ts`, reaches the kernel only through `import { type … } from './contracts.ts'`; module-graph skips type-only edges by default, which is the right answer for a runtime selection.

Re-checked after three more test files landed (1 211 entrypoints, the workspace packages resolved with `external.ignore: false` + `exclude: ['**/node_modules/**']` instead of `external.include`): 3 036 modules, 0 unresolved, 3.4 s graph under a loaded machine, 1 ms closure, 930 test files against `vitest related`'s 929 over the same five source files of `98163256`. The symmetric difference is three files: `plugins/observability/test/usage-port.test.ts` and `plugins/secret-stores/test/keychain-live.system.test.ts` selected only by the graph (reason not chased here), `plugins/inbox/test/categories.test.ts` only by `vitest related` (the type-only reach above). Two traps for WO4, both measured: `external.ignore: true` silently drops every `@maocode/*` edge and selects 184 files instead of 930, and `findImportChains(target)` enumerates *chains*, not entrypoints — capped at 5 000 it returned 5 000 chains for one changed file in 8 ms, so selection reads the public `graph` map (or `Module.importedBy`) and never that cap. `modviz` carries a fork of the same graph with a worker parse pool, but its package is 12.8 MB of UI dependencies and its `./modgraph` export points at a file the tarball does not ship.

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

## 6. Ataraxy combo

The owner asked for the `ataraxy-labs` organization to be read properly and combined with the static graph and the runtime record. All 17 repos were cloned on `emi-wsl` (WSL2 x86_64, 16 cores, Node 24.22.3) under `~/scratch/ataraxy/`, the prebuilt release binaries were checksum-verified and run there, never on the Mac. Per-repo verdicts are rows TS1–TS5 and TS14–TS28 in [plans/15](../15-inspiration.md#test-selection-2026-11-29); this section holds what was measured and the design.

### 6.1 What they built

One idea in three layers. **land** records, per test unit, every look the process makes in the kernel (eBPF, or `strace` without root), values each look by hash, and carries the stored verdict when every look hashes the same (`merge-laws/MergeLaws/Carry.lean` proves that sound for a hermetic unit). **sem** and **weave** parse code into entities with tree-sitter: sem answers impact and diff questions, weave merges per entity. **inspect** scores a diff's entities by risk. The recorder ships only as a 13 MB static binary inside `land-action` (no license file); `sem`, `weave` and `merge-laws` are MIT/Apache; `inspect` is FSL-1.1.

The recorder's data model (`inspect observe … --json`): a global `looked` list of strings and, per unit, indices into it plus `outcome`, `complete`, `escapes`, `wrote_tree`, `wrote_out`. A look is `file:<path>` (content read), `dir:<path>` (a listing), `kind:<path>` (an existence or type probe, a missing path included), `meta:<path>` (a stat) inside the tree, and `out:b|m|l:<path>` outside it. The state directory holds `record.json`, `facts/`, `hashes/` and `listing.json` (496 KB for three Python units).

### 6.2 Measured on `emi-wsl`

| Run | Result |
| --- | --- |
| land recorder, `land-action-example` (3 pytest units, `--sensor strace`) | record 0.8 s; edit `shop/receipt.py` → 1 ran, 2 carried; add `tests/new_helper.py` → 3 ran (`dir:tests` changed) |
| land entity layer, two tests over `src/math.ts` (`f`, `g`), edit `g`'s body | `node test/*.test.ts`: `f` carried; `vitest run --pool=forks`: `f` carried; `--pool=threads`: both reran; `node --test` (a child per file): both reran |
| same, trailing newline / a line inserted above `g` / a type-only edit in `g`'s signature | both reran (the skeleton keeps line positions) |
| `sem impact --diff 98163256~1..98163256 --tests` | 199 test files in 0.14 s: `pnpm-workspace.yaml` is not read, so every `@maocode/*` edge is lost |
| same with a scratch `workspaces` field in `package.json` | 962 in 0.12 s, a superset of `vitest related`'s 929 (+33, unattributed) |
| `sem impact --entity-id … --tests` per changed entity (29) | union 1 195 test files in 14 s: name-based entity edges (`Notice::id` → 864) are coarser than files |
| `inspect diff 98163256` | 53 entity reviews; `runtime.ts::boot` Critical, blast radius 10 000 |

Two conclusions. Static entity-level impact does not beat the file graph on TypeScript; function-level precision comes from what a unit *executed*, which is what land's entity layer reads from V8 and what our prototype already records. And the look model closes the two holes §1 left open: a `kind:` probe of a missing path or a `dir:` listing makes a new file rerun the units that looked for it, and a `file:` look on a fixture or `apps/cli/artifacts/*.txt` makes a data change rerun the units that read it.

### 6.3 The combo

```
change ──► static pass (@astahmer/module-graph, TS7) ──► candidate units
                                                         │
             record of each unit on its base ◄───────────┤
             (looks + executed bodies, §6.1 model)       ▼
                                          carry rule (Carry.lean, TS14):
                                          every look hashes the same,
                                          skeleton + executed bodies unchanged,
                                          last verdict passed, never flipped,
                                          record complete (no escapes)
                                                         │
                         carried ◄───────────────────────┴──────► run (and re-record)
```

1. **Static pass first, as the bound.** module-graph names the units that can reach the change. A unit outside that set and without a record still runs (no record means no proof), so the static pass never removes a unit on its own; it orders and bounds.
2. **Record per unit, land's model, our recorders.** In-process: the existing Vitest setup hook keeps its V8 coverage and adds, per touched file, the skeleton hash (oxc: the file with function bodies blanked) and the hash of each executed body. Out-of-process reads (fixtures, artifacts, children, missing-path probes): a Linux adapter that runs the unit under `strace -f -e trace=%file,getdents64` through `effect/process` and maps syscalls to `file:` / `dir:` / `kind:` / `meta:` looks; on macOS, no read adapter, so any change that is not a TS source the V8 record covers runs the static set.
3. **Carry rule, proven shape.** The decision function is a pure function over (record, current hashes) whose property tests state `carry_sound` and `unrelated_change` from `Carry.lean`. Refusals name the look that changed, as land's `why` does.
4. **Hermeticity and flakes.** Vitest stays on `pool: 'forks'` (measured: threads loses the entity layer). A unit that writes outside its scratch home is an escape, not carried. A failed unit is never carried; one that fails beside others is rerun alone, and a flip goes to quarantine.
5. **Records per workspace.** Each jj workspace keeps its record beside `main@origin`'s; only the land queue's green run writes main's.
6. **Not taken:** land's binary (no license; asking is an open row in [31-deferred](../31-deferred.md#test-selection-ataraxy-combo)), the hosted product, `sem` as a selector (a cross-check at most), weave (deferred, merge not selection), inspect (FSL, review not selection).

### 6.4 First work order

**WO1 — `tooling/test-select`: record format and carry decision, no recorder yet.**

1. `tooling/test-select/src/record.ts`: Effect Schema for `UnitRecord { unit, tree, verdict: passed | failed | flaky, complete, escapes, looks: Array<{ kind: file | dir | kind | meta, path, hash }>, functions: Array<{ path, skeleton, bodies: Array<{ start, end, hash }> }> }`, one JSON file per unit under the workspace's record directory.
2. `tooling/test-select/src/carry.ts`: `decide({ record, current })` → `Carried` or `Run { reason: no-record | look-changed(path) | skeleton-changed(path) | body-changed(path, start) | failed | flaky | incomplete }`. `current` hashes come from `FileSystem` and oxc; no `node:*`.
3. Tests, all failing first: the property pair from `Carry.lean` over generated snapshots; the five fixtures measured above as unit cases (edit `g`'s body carries `f`; trailing newline reruns both; a new file in a listed directory reruns; a missing-path probe that now exists reruns; a failed record never carries).
4. Acceptance: `pnpm exec vitest run tooling/test-select` green; the decision on the `math.ts` fixture matches land's recorder on `emi-wsl` case for case.

WO2 wires the V8 hook to write `functions`; WO3 the Linux `strace` adapter for `looks`; WO4 the `tests.select` operation over module-graph + records. Each lands behind the off-by-default switch of §3.
