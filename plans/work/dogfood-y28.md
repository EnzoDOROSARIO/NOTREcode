# dogfood Y28: maocode's agent sweeps `plugins/instructions`' dead code (2026-11-30)

A dogfood session in this worktree: the task below was carried out by maocode's own agent on the Mistral Vibe runtime,
with the supervisor landing only what the agent produced and recording where the harness got in the way. This file is
the report; the same summary is in `~/notes-gy28-dogfood-knip-instructions.md`.

**Task (verbatim, the knip recipe of the batch's work orders).** *Knip sweep:* `node_modules/.bin/knip --reporter json
--no-progress --no-exit-code --no-config-hints --include-entry-exports --workspace <dir>` lists the slice; per finding
drop the `export` (or the whole symbol when `ast-outline grep <Name> packages plugins apps tooling --kind call,ref,import`
finds no user), drop barrel re-exports and `package.json` `exports` subpaths nobody imports; a package's own test imports
`../src/<file>.ts`, never the barrel — rewrite the import rather than keep an export; first lower the slice's caps to 0
(in the workspace; the lead commits caps) and show `node --run lint:unused` red.

**What landed** (three commits, one per step).

1. `ab2580040 refactor(instructions): export from the root only what another package imports` — `src/index.ts` is now
   two lines (`instructionsResolve`, `instructionsPlugin`), and the plugin's three tests import the module they use
   (`../src/contracts.ts`, `../src/plugin.ts`, `../src/explain.ts`) as `parsing.test.ts` already did.
2. `7b3324614 refactor(instructions): keep the three output schemas inside the module` — `contracts.ts`'s `ResolveOutput`,
   `InstructionStatus` and `ListOutput` lose `export` (both are built and used in that module, by `defineOperation` and by
   `InstructionEntry`) and their three `export type X = typeof X.Type` companions are deleted: no reader anywhere.
3. this file and its row in [README.md](README.md).

The `package.json` `exports` table was **not** edited (S18 owns it); both subpaths (`"."`, `"./contracts"`) have real
importers, so the sweep reports nothing to drop there, and one wanted subpath the sweep cannot add (finding 1).

**Red first, on unchanged source, caps at 0 for the slice** (`tooling/knip/caps.json`, `plugins/instructions exports`:

12 → 0):

```text
$ node --run lint:unused
over cap: plugins/instructions exports 12 > 0
  plugins/instructions/src/contracts.ts:50 unused exports ResolveOutput
  plugins/instructions/src/contracts.ts:57 unused exports InstructionStatus
  plugins/instructions/src/contracts.ts:82 unused exports ListOutput
  plugins/instructions/src/index.ts:2 unused exports InstructionDocument
  plugins/instructions/src/index.ts:3 unused exports InstructionEntry
  plugins/instructions/src/index.ts:4 unused exports InstructionMatch
  plugins/instructions/src/index.ts:5 unused exports InstructionReason
  plugins/instructions/src/index.ts:6 unused exports InstructionScope
  plugins/instructions/src/index.ts:7 unused exports InstructionsError
  plugins/instructions/src/index.ts:8 unused exports InstructionStatus
  plugins/instructions/src/index.ts:11 unused exports ListOutput
  plugins/instructions/src/index.ts:13 unused exports ResolveOutput
Delete the unused file, export, type or dependency listed above (each names its file and line), or declare the file as
an entry in knip.jsonc when something launches it by path. Never raise a cap to pass: lower it with `node
tooling/knip/main.ts --write` after removing findings.
[05:26:06.506] ERROR (#1): KnipGateFailed: 1 workspace issue kind(s) above their knip cap.
```

Green after step 1 (3 left, all in `contracts.ts`), then after step 2 with the slice's cap still at 0:

```text
$ node --run lint:unused
knip: 481 unused files, exports, types and dependencies, all within caps. 6 cap(s) can go down: run with --write.

$ pnpm exec vitest run plugins/instructions/test tooling/knip/test/knip.test.ts
 ✓ plugins/instructions/test/headless.test.ts (2)  ✓ discovery.test.ts (9)  ✓ parsing.test.ts (5)  ✓ knip.test.ts (2)
 Test Files  4 passed (4)   Tests  18 passed (18)
```

The caps line is the lead's: `tooling/knip/caps.json` is outside this order's `Own:`, so the branch commits the source
with the key back at 12 and the lead's `chore(knip)` commit carries

```jsonc
"plugins/instructions exports": 12,  →  "plugins/instructions exports": 0,
```

**Measured loop.** First red `05:26:06`, slice at three findings `05:26:23`, slice at zero `05:27:48`, every gate green
`05:31:20` — four minutes of wall clock and about 25 tool calls for twelve findings across two files and three test
imports. No product defect: every red this session was the over-cap report itself, and no gate failed twice for the same
reason. The test-import rule was **given** by the recipe, not discovered; what the session did find on its own is that
`parsing.test.ts` already imported `../src/frontmatter.ts` directly, which is the precedent to copy and the cheapest way
to answer "does the barrel have a user this report cannot see".

**Verified:** `node --run lint:unused` → slice at 0 findings with its cap at 0 (the red above, then the green);
`pnpm exec vitest run plugins/instructions/test tooling/knip/test/knip.test.ts` → 18 passed; `node --run typecheck` →
clean (the whole repository, so the twelve consumers of `@maocode/instructions` and `…/contracts` typecheck against the
trimmed barrel); `node --run lint` → 0 errors, 921 warnings within caps, no cycles, knip within caps; `node --run fmt:check`
→ clean; `node --run regen -- --check` → every generated file current; `node --run features:check` → exit 0, the same
`workspace-jj`/`members`/`team` rows `main@origin` reports.
**Unverified:** the ratchet itself — the branch commits the slice's cap back at 12, so `node --run lint:unused` prints
`7 cap(s) can go down` (6 while the slice's cap sat at 0, i.e. this slice was one of them). The caps commit is the
lead's, by this order's `Own:`; finding 6 is that contradiction.

| #  | Friction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Severity | Evidence                                                                                                                                                             | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                                                                                                                             |
| -- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | The sweep leaves the plugin's one documented helper unreachable: `describeReason` was only exported through the root barrel, so after the barrel is trimmed to what other packages import, the README's own example (`import { describeReason, … } from '@maocode/instructions'`) names an import that no longer resolves, and no gate reads a README snippet. Its only remaining importer is `test/discovery.test.ts`, so by the pre-release rule it is either dead code or it needs a path                                                                                                             | Medium   | `plugins/instructions/README.md:9-10,23`; `grep -rn describeReason` → `src/explain.ts`, `test/discovery.test.ts` only                                                   | Decide in the sweep: delete `src/explain.ts` and the two `describeReason` assertions in `discovery.test.ts`, or give it a `"./explain"` subpath and a README import that names it (S18 owns `package.json`). Seam: the plugin's `exports` table, then the README's two lines — neither is in a sweep order's `Own:`.                                                                                                        |
| 2  | `ast-outline`, the tool the recipe names for "does anything reference this symbol", does not exist in this checkout: no binary in `node_modules/.bin`, no `node --run` script, nothing under `tooling/`. The session used `grep -rn` for all twelve names, which is what it would have done anyway                                                                                                                                                                                                                                       | Low      | `ls node_modules/.bin \| grep -i outline` → nothing; `node -e 'Object.keys(scripts)'` → no `outline`                                                                  | Name a command a fresh workspace has (`grep -rn "<Name>" packages plugins apps tooling`), or ship the recipe's own `tooling/knip/who-uses.ts`. Seam: the recipe text.                                                                                                                                                                                                                                                  |
| 3  | Knip reports a declaration and its `typeof X.Type` companion under one finding, so fixing exactly the reported lines leaves the alias behind: `ResolveOutput`, `InstructionStatus` and `ListOutput` each keep `export type X = typeof X.Type` with no reader, and neither `node --run typecheck` nor knip says so. The session deleted them because the sweep's rule is "delete dead code", not because anything asked                                                                                                                                                                                                                                                        | Medium   | `plugins/instructions/src/contracts.ts:55,64,89` before the change; the slice reported `exports` only, never `types`, for those three names                          | One line in the recipe: a dropped export takes its `typeof <Name>.Type` companion with it. Seam: the recipe, or a knip `types` finding for a type whose value is already reported (upstream shape, so the recipe is cheaper).                                                                                                                                                                                            |
| 4  | The plugin's own documentation of its contract is stale in a second place for the same reason: the README opens its contract list with "contracts in `@maocode/instructions/contracts`, **re-exported from `.`**", which was just made false for nine of the twelve names. A sweep edits code, and the prose that describes the surface it changed is outside every sweep's `Own:`                                                                                                                                                                                                                                                                                     | Low      | `plugins/instructions/README.md:9`; `src/index.ts` after step 1                                                                                                       | Same seam as 1: name `plugins/<id>/README.md` in a sweep order's `Own:` so one session can make the code and the prose agree, or have `features:check` read a plugin README's import lines.                                                                                                                                                                                                                           |
| 5  | knip's own README argues the opposite of the sweep it ships: rule 6.2 says "a declaration is capped, never tagged `@public`" and counts the 729 findings in plugin `src/index.ts` re-exports as the ratchet's signal, while Y19–Y24 and this order delete exactly those. A reader who opens the README first cannot tell whether the cap is a floor to lower to zero or a permanent allowance                                                                                                                                                                                                                                                                            | Medium   | `tooling/knip/README.md#6` "A declaration is capped, never tagged `@public`"; this order's recipe                                                                      | Add one sentence to 6.2: a slice a sweep visits has its cap lowered to 0 and its declarations deleted (the re-export rule), and the cap only exists to stop a *new* one appearing in a workspace nobody has swept yet. Seam: the README.                                                                                                                                                                              |
| 6  | The order's `Done:` requires "caps to 0, red, green" while its `Own:` list excludes `tooling/knip/caps.json`, so the executor demonstrates the red with a worktree edit it must revert before committing and the branch ships cap 12 with zero findings (`6 cap(s) can go down`). U30 finding 6 and V28 finding 9 are the same shape for `plans/work/README.md`                                                                                                                                                                                                                                                                                                         | Medium   | this order's `Own:` against its `Done:`; `node --run lint:unused` on the branch; the caps hunk above                                                                    | Name `tooling/knip/caps.json` in `Own:` for sweep orders (the lead still owns `--write` across the whole tree, but one key a sweep emptied is the sweep's to lower) and `plans/work/README.md` in `Own:` for dogfood orders.                                                                                                                                                                                            |
| 7  | The order's `Own:` says "`plugins/instructions/src/**` minus `src/tui/**`" but the plugin has no `src/tui`: the exclusion is copied from a template, harmless here, and it hides the real boundary question (is `README.md` in or out — findings 1 and 4 say it must be in)                                                                                                                                                                                                                                                                                                                                                                                             | Low      | `find plugins/instructions -type d` → `src`, `test`; `Own:` line                                                                                                      | Generate the `Own:` line from the slice (`plugins/<id>/src/**`, `plugins/<id>/README.md`, `test/**` when imports move) instead of pasting a template. Seam: the work order.                                                                                                                                                                                                                                             |
| 8  | The brief the order cites, `.tmp/briefs/e/dogfood-e5.md`, is still not in an executor worktree (U30 finding 5, V28 finding 8, unchanged), so the session rules came from the order's own text                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Low      | `cat .tmp/briefs/e/dogfood-e5.md` → no such file                                                                                                                      | Ship the rules inside the order, or point at a path a fresh workspace has.                                                                                                                                                                                                                                                                                                                                             |

**Fit.** The seam the order named (knip's per-workspace slice) held: twelve findings, three commits, no declaration that
a consumer needed, and the trimmed barrel is what the bundle already shipped minus nine re-exports. What the sweep does
not reach is prose and paths: `describeReason` lost its only public door (1), the README still promises the door (4), and
the caps line cannot be committed by the executor who proves it (6).
