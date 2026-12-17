---
work: plan
id: tcpk4m9q
workstream: rcjhw814
short: Typecheck
audience: internal
---
# Incremental per-package typecheck

Status: `DECIDED` 2026-12-16. Owner ask (2026-12-16 01:33, thread 48359446): make a typecheck
available per package so only that package is rechecked, evaluate composite projects and
tsbuildinfo, and let the affected run reuse the same incremental state.

## 1. What `tsrs` 7.1.0-beta.tsrs4 supports

Checked against the installed package and the matching upstream tag
`v7.1.0-beta.tsrs4` (source paths cited so the next reader can re-check instead of trusting
a README):

1. `composite`, `references`, `incremental` and `tsBuildInfoFile` are all in the installed
   tsconfig schema (`node_modules/tsrs/schemas/tsconfig.schema.json`: `references` line 46,
   `composite` line 291, `incremental` line 572, `tsBuildInfoFile` line 1702; `declaration`
   defaults to false unless `composite` is set, line 352). `node_modules/tsrs/package.json`
   is `7.1.0-beta.tsrs4`, and `node_modules/tsrs/UPSTREAM.json` pins TypeScript commit
   `3e9236361fa97a9e6c685f4833ac457ae2d8c50a`.
2. `--build` / `-b` is parsed as a build command
   (`crates/tsrs_execute/src/execute.rs`: `-b | --b | -build | --build`); the build
   orchestrator reads and writes one `.tsbuildinfo` per project and skips up-to-date
   projects (`crates/tsrs_execute/src/build/buildtask.rs`,
   `crates/tsrs_tsoptions/src/outputpaths.rs` `get_build_info_file_name`). The upstream
   compatibility table lists `--build (project references)` as supported, with the
   documented gaps (`--init`, help text, `--locale`, `--generateTrace`).
3. `composite` is not free: `CompilerOptions::get_emit_declarations` returns true when
   `declaration || composite` (`crates/tsrs_core/src/compileroptions.rs`), and
   `program.rs` runs declaration diagnostics under `--noEmit` when the project emits
   declarations. A referenced project must have `composite: true` and must not have
   `noEmit: true` (`REFERENCED_PROJECT_0_MUST_HAVE_SETTING_COMPOSITE_COLON_TRUE`,
   `REFERENCED_PROJECT_0_MAY_NOT_DISABLE_EMIT` in
   `crates/tsrs_compiler/src/program.rs`). `emitDeclarationOnly` is allowed with
   `composite`, and `allowImportingTsExtensions` is allowed with `emitDeclarationOnly`.
4. Decision: do **not** turn this repository's single noEmit root program into 158 composite
   projects in this slice. It would force declaration emit for every package, change
   diagnostics (declaration emit can add diagnostics the noEmit check never reports), and
   the workspace has cross-directory sources (`plugins/*/ui`, `tooling/ui-scenes`) that are
   included through imports, not through the root tsconfig's `include` list. `--build`
   would also make the landing gate's whole-repository cold run pay declaration emit for
   every package. We keep tsrs in `--noEmit --incremental --tsBuildInfoFile <scope>` mode
   and make the scopes, the per-package command and the tsbuildinfo reuse explicit.

## 2. Per-package tsconfig layout

No per-package `tsconfig.json` is committed. The root `tsconfig.json` remains the one
source of the include list and `tsconfig.base.json` the one compiler-option source.
`node --run typecheck -- <pkg>` resolves `<pkg>` to a workspace package (full name
`@notrecode/acp`, short name `acp`, or repo-relative directory `plugins/acp`) and writes a
generated config under `node_modules/.cache/notrecode-typecheck/tsconfig-<scope>.json`:

- `extends` the absolute path of `tsconfig.base.json`;
- `include` the absolute directories the root `tsconfig.json` include entries select and
  the deepest workspace package owns (e.g. `plugins/acp/src` and, when it has no own test
  package, `plugins/acp/test`), plus every ambient `.d.ts` pattern under the root include
  entries, exactly as the affected scope does today. Absolute paths are required because
  tsrs matches an absolute include entry where a `../` entry selects nothing (measured in
  `tooling/typecheck/main.ts`);
- no `composite`, no `declaration`, no emitted JS/d.ts: the base's `noEmit` and the CLI's
  `--incremental --tsBuildInfoFile <scope>.tsbuildinfo` stay in force. Files imported from
  sibling packages (`plugins/*/ui`, cross-package relative imports) are pulled into the
  program by TypeScript itself, as they are in the whole-repository run, and report their
  diagnostics only for files in the selected scope.

A package that owns no include directory refuses with the list of package names that do;
an unscoped token names the accepted forms and the closest matches.

## 3. How the affected set maps to projects / `tsc -b`

The affected plan stays the existing closure over the pnpm workspace graph: changed files
are read against `origin/main` (or `NOTRECODE_TYPECHECK_BASE`), mapped to the deepest
owning package, and closed over dependents transitively. A single generated scope config
holds the union of the affected packages' include directories; the per-package command
uses the same generator with only that package's include directories.

If we ever adopt `tsrs -b`, the mapping is mechanically this: one composite project config
per unit (workspace package plus the `outside` unit for `tooling/`, root files and any
include directory no package owns), `references` from a package to its workspace
dependencies and from `outside` to the packages its sources import, a solution
`tsconfig.json` whose `references` are the changed packages + every transitive dependent,
and `tsrs --fast -b <solution>`: the orchestrator builds referenced dependencies that are
out of date first, writes each project's own `.tsbuildinfo`/declarations, and skips
up-to-date projects. That is recorded here as the rejected alternative of §1: it needs
declaration emit and per-package include lists that today's root include does not contain.

Until then, incremental reuse is per scope: the affected scope and a single-package scope
that selects the same include directories have the same scope name (`sha256(include
list).slice(0, 16)`) and therefore the same `.tsbuildinfo`.

## 4. Where tsbuildinfo lives so fleet hosts reuse it

Two copies, never committed:

1. **Workspace store** — `node_modules/.cache/notrecode-typecheck/<scope>.tsbuildinfo`,
   where tsrs reads/writes it. Paths inside are relative to the buildinfo directory, so
   the file is portable between workspaces with the same relative layout (bench: a state
   copied between sibling workspaces reused unchanged).
2. **Host state cache** — `${NOTRECODE_TYPECHECK_STATE_DIR:-$XDG_CACHE_HOME/notrecode/typecheck-state/<scope>.tsbuildinfo}`
   (else `~/.cache/notrecode/typecheck-state`). Before a tsrs run the workspace store is
   seeded from this file when missing; after a green run the workspace file is copied back
   atomically. `test:remote` materializes a fresh snapshot directory and deletes it after
   the shard, while this cache lives under the worker's `$XDG_CACHE_HOME`; the worker's
   `node_modules` cache archive carries `node_modules/.cache` but is re-created per
   snapshot, so the host state cache is what makes the second and one-file-change runs
   warm on a fleet host.

The shared result cache (`tooling/cache`) already stores signed pass *verdicts* keyed per
typecheck unit, so an unchanged unit is skipped across hosts without tsrs. It is not used
for tsbuildinfo: buildinfo is per-scope mutable state, hundreds of KB to MB, and tsrs
validates its own content/version. The host cache is deliberately unsigned build state
like the Knip/Vitest caches; a mismatch only costs a cold check, never a false pass.

## 5. Revisions

| # | Title | What |
| --- | --- | --- |
| 1 | `docs(plans): plan incremental per-package typecheck` | this plan + VISION line |
| 2 | `feat(typecheck): typecheck a single workspace package on demand` | `node --run typecheck -- <pkg>`: package resolution, generated scope config, tests |
| 3 | `feat(typecheck): persist per-scope tsbuildinfo for fleet reuse` | host state cache restore/save for every mode (affected, all, package), env + tests |
| 4 | `docs(bench): record per-package typecheck timings on the fleet` | before/after cold, warm no-change and one-file-change numbers measured with `node --run test:remote` on cachyos/m1 |

Verified: installed `node_modules/tsrs` package and the upstream tag source; no tsrs or
typecheck run on this Mac.

## 6. `isolatedDeclarations`: `DEFERRED` (owner, 2026-12-17)

Measured on cachyos (tsc 7.0.2, a scratch worktree at origin/main), TS9xxx errors inside each package:

| package | TS9xxx errors | main codes |
| --- | --- | --- |
| kernel | 81 | 46 TS9021, 20 TS9010 |
| runtime-contracts | 1151 | 905 TS9013 |
| integration-queue | 422 | 177 TS9013, 71 TS9021, 69 TS9010 |

Almost all of them are inferred types on exported Schema and Effect constants: about 1650 annotations for these three
packages alone. A per-package `tsc` takes 0.5–1.1 s against 32 s for the whole repo, and an include subset gets that
without the flag, so the gate selects per-package typecheck by include subsets (revision 2) instead. Revisit when a
package is published with emitted `.d.ts`.
