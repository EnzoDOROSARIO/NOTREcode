> Status (2026-11-30): **D2's rule landed** (`sorted-pin`); the sort window that marks and sorts the grant lists is open, as is E's timeout scale.

## Progress

| Chunk | State | Evidence |
| ----- | ----- | -------- |
| A `regen` | landed | `tooling/regen/{main.ts,generated.ts}`, `node --run regen -- --check` |
| B `land` | landed | `tooling/land/{main,jj,gates,queue,selection}.ts`, `tooling/land/test/land.system.test.ts` |
| C recordings and screenshots | landed | `apps/cli/test/scrub.ts`, `apps/web/test/screenshot-write.ts` |
| E1 affected tests (amended) | landed | `tooling/land/selection.ts`, `tooling/land/test/selection.test.ts` |
| **D1 `map --fix`** | **landed 2026-11-29** | `verification/src/scratch/feature-map.ts` (`FeatureMap.fix`, `FeatureMap.todo`, `unwrap`), `node --run map`, `verification/test/feature-map.test.ts`, `verification/test/feature-map-fix.system.test.ts` (a real jj conflict in a scratch repo, resolved by regenerating) |
| D2a `sorted-pin` rule | **landed 2026-11-30** | `tooling/antislop/maocode/index.mjs` (`sorted-pin`, `pinnedEntries`, `leadingComments`, `sorter`), fixtures `fixtures/{bad,good}/sorted-pin.ts`, `node --run lint:repo-rules` (17 bad, 13 good) |
| D2b the sort window (marker + one-time sort of the grant lists) | **open** | nothing marked: no `// pin: sorted` in `packages/runtime/src/exposure.ts` |
| E2 timeout scale (`MAOCODE_TIMEOUT_SCALE`) | **open** | `vitest.config.ts` has a fixed `testTimeout: 10_000` |

**Resume here (2026-11-30):** D1 landed, and D2's rule with it; the land tool's map gate now has a real fixer (`tooling/land/gates.ts` used to print
a hint for a command that did not exist). Next, in this order: (1) D2b, the sort window, as its own landing window — sorting
`packages/runtime/src/exposure.ts` (348 permission lines) plus the four `remote-coverage.test.ts` lists, `guest-exposure.test.ts`
and the `no-node-imports.test.ts` lists reorders every grant at once, so it is a conflict magnet itself while stacks are in
flight (the rule it needs is landed; Oxlint 1.95 does run a JS plugin's autofix when the rule declares `meta.fixable: 'code'`,
so the window is `oxlint --fix` once the markers are in); (2) E2, the timeout scale
of §E2, whose load reader must go through `Host`. D1's decisions are at the bottom of this file.

Two findings from D1 worth keeping:

1. `definedIn` is **not** registry data in this repo (no contract carries where an operation is defined; `mao ops --json`
   lists ids only), so `--fix` writes the operations cell and the staged row's operations, and leaves `definedIn`, `cli` and
   `evidence` as `TODO` for a person. D3's row for the map still holds for those cells.
2. The committed map was ragged (columns aligned once, then rows appended unpadded) and four operations cells were
   unsorted, so the first `map --fix` rewrote exactly those four cells (`cache`, `sessions`, `shell`, `workspaces`) and
   nothing else: the fix rewrites a cell in place, keeping the padding the file already uses, and never re-pads the table.


# deterministic — stop hand-resolving generated files, pins, churn and landing slips

Base: `main@origin` (`vwqovzkl adfc9e41`, read 2026-11-26). Each executor works in
`/Users/astahmer/dev/maocode-threads/agent-<name>` (`node tooling/agent-workspace/main.ts <name>`). Read `AGENTS.md` +
`PRINCIPLES.md` first. Use `node --run <script>`, never `pnpm run`, in loops. Default test timeout is 2 s; a test that boots a
runtime sets a longer one with a `// reason` comment. A timeout under load: rerun the file alone before you debug.

Goal: a lead lands ~40 stacks a day. Every step that today needs a human decision but has exactly one right answer becomes a
command: generated files are regenerated, never merged; registry-derived pins are written by a `--fix`, review pins stay
manual but stop conflicting; recordings are byte-stable; the land script verifies each jj write instead of trusting it.

## Findings (measured 2026-11-26 on main@origin)

1. **Volume.** 824 commits on `main` in 7 days; 51 contain "regenerate". Files touched by the last 40 `chore: regenerate`
   commits: `docs/reference/operations.md` 6, `commands.md` 6, `config.md` 4, `render-parity/*` 3, `sdk/src/generated/operations.ts`
   2, `quick-start.transcript.txt` 2, `catalog.json` 2, `feature-map.md` 2, conformance baseline 1, `w1.test.ts` 1.
2. **Every generated reference page opens with an aggregate count line** that any two additions both rewrite, so two stacks that
   each add one operation *always* conflict on line 5 even when their table rows land far apart:
   `commands.md:5` "552 commands, 421 generated…", `operations.md:5` "604 operations; 480 exposed…, 51 destructive",
   `config.md:5` "386 settings in 75 plugins". `packages/sdk/src/generated/operations.ts:3` is one 6 kB line
   (`exposedOperationIds = [...]`): any added id conflicts with any other.
3. **Generators already regenerate over conflict markers** (they compare full text, `docs/src/main.ts` `stale` filter, and
   `sdk-gen.ts` `current === source`), but only `docs:build` writes `docs/reference/`, and it also runs the Astro build (minutes).
   There is no reference-only mode, and nothing regenerates render-parity, the quick-start transcript or TUI screens in one go.
4. **pnpm's lockfile auto-merge cannot read jj markers.** pnpm 12.23.0 (pinned) parses only git markers
   (`MERGE_CONFLICT_* = "<<<<<<<" "=======" "|||||||" ">>>>>>>"`, read from its bundle); jj 0.46's default `diff` style writes
   `%%%%%%%`/`+++++++` sections. `pnpm install --frozen-lockfile` (the land script) refuses a conflicted lockfile anyway.
5. **jj merge tools cannot regenerate.** jj 0.46 `jj resolve --tool` runs a 3-way tool per file on `$base $left $right
   $output`; the tool never sees the rest of the tree, so it cannot boot the registry. `jj fix` is per-file stdin→stdout, same
   limit. The only useful jj-native piece is a side pick (`:ours`/`:theirs`, or `jj restore --from`), followed by a regen.
6. **Land script `/tmp/mao-land-one.sh` trusts its writes.** `jj describe … >/dev/null 2>&1` (a git index lock fails silently →
   "wip" reached main once: the later `BAD_DESCRIPTION` guard reads `$top`, but the loop's success test is "description not
   empty", which the old text also passes); `jj restore … >/dev/null` unchecked; auto-resolve restores only *conflicted*
   commits, from their (stale) parent, so intermediate commits still carry hand-written generated diffs; the regen lands as a
   separate `chore:` commit; the gate counts `error TS` with grep; tests run only the paths the lead types plus
   `no-node-imports`, with `--testTimeout=180000` and `--maxWorkers=3` (so a 2 s flake under 40-agent load is either hidden or
   random); push is checked against `main@origin` without a fetch; no `divergent()` check; no lock, so two landers race.
7. **Recordings churn because ids, clock and event timing leak.** `apps/cli/artifacts/budgets-session.txt` last diff: a run
   uuid (`run 56a474e7-…` → `run d3dceba6-…`), `forecast 2 calls` → `forecast 1 calls` (wall clock), and ten
   `[run activity …]` lines that appear or not (event subscription races the run). `recordOutput`
   (`apps/cli/test/harness.ts:156-171`) scrubs only caller-given pairs and ISO timestamps. 82 `randomUUID(` call sites in
   non-test sources; ids are not drawn from an Effect service, so a test cannot seed them.
8. **Screenshots are written, never compared**: `page.screenshot({ path })` in `apps/web/test/{dev-session,served-ui.system,
   server-clients.system}.ts` and `verification/src/scratch/drive.ts:212` rewrite the PNG on every `MAOCODE_SCREENSHOTS=1` run.
9. **Pin inventory** (lines of quoted op-id literals per file): `packages/runtime/src/exposure.ts` 348,
   `apps/cli/test/remote-coverage.test.ts` 40, `packages/runtime/test/guest-exposure.test.ts` 38, `apps/cli/src/command-table.ts`
   19, `apps/cli/test/cli.test.ts` 15, `spaces-exposure.test.ts` 12, `portals-exposure.test.ts` 8, `runtime/src/builtins.ts` 8;
   plus `feature-map.md` (one row per namespace, ops column checked by `map --check`), `features.json` × 15 plugins (proof
   entries pin exact test titles), `packages/transport/test/no-node-imports.test.ts` (`adapters`, `processReaders`),
   `packages/conformance/test/builtins-baseline.json`, `apps/tui/test/__screens__/*.txt`, `apps/web/test/palette.test.ts`.
   Most review pins are appended at the end of their array: two stacks appending to the same list always conflict; inserting at
   the sorted position only conflicts when the two ids are neighbours.
10. **Already deterministic, reuse:** `.oxlintrc.json:97` bans the `@effect/platform-node` barrel (no autofix);
    `vitest related` is the repo's chosen affected-test selector (`plans/25-dshfiles-dx-review.md` L5); jj `divergent()` revset
    works on 0.46; `plugins/integration-queue` already models a one-at-a-time queue (`integrations.enqueue`).

## The pnpm question — recommendation

Yes, with the pnpm *model* (regenerate from source, never merge text), not a jj merge tool. Combination:

1. **`node --run regen` (option 1) is the resolver.** Lander: for every commit in the rebased stack, restore every generated path
   from `main@origin` (`jj restore --from main@origin --to <c> <paths>`), not from the conflicted commit's parent; then one
   `regen` at the tip, squashed into the tip commit. Generated files therefore never carry a stack's own edits and never
   conflict, by construction. `pnpm-lock.yaml` is in the same list: restore from main, then `pnpm install --lockfile-only
   --prefer-offline`, which re-resolves only what the stack's `package.json` edits added (no marker parsing, so the jj/git
   marker-style mismatch is moot).
2. **Kill the conflict magnets in the generators (cheap half of option 3):** drop the count lines from the three reference pages
   (or move them to the end of the page, after the last table, where an append lands anyway — still a conflict, so dropping is
   better: the site can count rows); emit `exposedOperationIds` one id per line. No file split: one-file-per-operation would
   create ~600 files in `docs/reference/` for a problem regen already solves, and the site wants one page.
3. **Stop versioning `docs/reference/catalog.json` (option 4, one file):** 14 556 lines, read only by `docs/src/catalog.ts`
   (catalog pages, builder data) at build time; everything a reviewer needs from it is already in `operations.md`/`config.md`.
   Keep versioned: the three `.md` pages (the review signal docs/README.md decision 3 wants), `sdk/src/generated/operations.ts`
   (type-imported by `packages/sdk/src/registry.ts`; typecheck and the published package need it without booting a runtime),
   the quick-start transcript and CLI artifacts (they *are* the proof, golden rule 9), render-parity (baselines by definition).
4. **jj (option 2): no merge tool.** Record why in docs: a per-file 3-way tool cannot boot the registry.

## Chunks and owners (disjoint files)

| Chunk | Executor | Owns (create/edit) |
| ----- | -------- | ------------------ |
| A regen | flash-1 | NEW `tooling/regen/{main.ts,generated.ts,README.md}`, `tooling/regen/test/regen.test.ts`; EDIT `package.json` (`regen` script), `docs/src/main.ts` (`reference` mode), `docs/src/reference.ts` (drop count lines), `packages/sdk/src/generate.ts` (one id per line), `docs/reference/*`, `packages/sdk/src/generated/operations.ts`, `.gitignore` + `docs/src/catalog.ts` (catalog.json leaves VCS), `docs/README.md` decision 3, `.github/workflows/ci.yml` (`regen --check`) |
| B land | flash-2 | NEW `tooling/land/{main.ts,jj.ts,gates.ts,queue.ts,README.md}`, `tooling/land/test/*.test.ts`; EDIT `package.json` (`land` script). Imports `tooling/regen/generated.ts` from A (stub the list if A has not landed) |
| C recordings | flash-3 | EDIT `apps/cli/test/harness.ts` (`recordOutput`), NEW `apps/cli/test/scrub.ts` + test; NEW `apps/web/test/screenshot-write.ts` shared by `dev-session.ts`, `served-ui.system.test.ts`, `server-clients.system.test.ts`; EDIT `verification/src/scratch/drive.ts` L212; the run-event race fix in the CLI chat renderer (find owner first, see C4) |
| D pins | flash-4 | EDIT `verification/src/scratch/{feature-map.ts,main.ts}` (`map --fix`), the `sorted-pin` rule in `tooling/antislop/maocode/index.mjs` (+ fixtures; landed 2026-11-30), `maocode/sorted-pin` in `.oxlintrc.json` at the sort window; sort pass over `exposure.ts`, `remote-coverage.test.ts`, `guest-exposure.test.ts`, `no-node-imports.test.ts` (sort only, no membership change) |
| E timeouts + affected tests | after B | EDIT `vitest.config.ts`, NEW `tooling/land/affected.ts`; one helper for per-test timeouts (see E2) |

**Never touch:** `apps/web/src/**`, `VISION.md`, any membership of an exposure group (D sorts, never adds or removes).

---

## Chunk A — `node --run regen` (flash-1)

A1. **Failing test first.** `tooling/regen/test/regen.test.ts`: copy the repo into a temp dir is too slow; instead unit-test
the pure parts: `generated.ts` exports `generatedPaths` (globs) and `isConflicted(text)` (jj `diff`, `snapshot` and git
markers: lines starting `<<<<<<< `, `%%%%%%% `, `+++++++ `, `------- `, `>>>>>>> `). Test: a jj-style conflicted
`operations.md` → `true`; a clean one → `false`. Must fail before `generated.ts` exists.

A2. `tooling/regen/generated.ts` — the single list everyone imports (land script, CI, lint):
```ts
export const generated = [
  { paths: ['docs/reference/commands.md', 'docs/reference/operations.md', 'docs/reference/config.md'], run: ['node', 'docs/src/main.ts', 'reference'] },
  { paths: ['packages/sdk/src/generated/operations.ts'], run: ['node', 'packages/sdk/src/bin/sdk-gen.ts'] },
  { paths: ['pnpm-lock.yaml'], run: ['pnpm', 'install', '--lockfile-only', '--prefer-offline'] },
  { paths: ['docs/start/quick-start.transcript.txt'], run: ['env', 'MAOCODE_SCREENSHOTS=1', 'pnpm', 'exec', 'vitest', 'run', 'docs/test/quick-start.system.test.ts'] },
  { paths: ['apps/cli/artifacts/render-parity/**'], run: ['env', 'MAOCODE_RENDER_BASELINE=1', 'pnpm', 'exec', 'vitest', 'run', 'apps/cli/test/render-parity.test.ts'] },
  { paths: ['apps/tui/test/__screens__/**'], run: [/* the TUI screen test with its update flag: find it, see open question 4 */] },
] as const
```
Order matters: lockfile first (install), then sdk, then docs (docs boots the CLI).

A3. `docs/src/main.ts`: add mode `reference` = the `build` path up to writing `stale` reference files, without `writeTree` /
`astroBuild`. Keep `check` and `build` unchanged. Usage string updated.

A4. `tooling/regen/main.ts` (Effect, `NodeServices`, no `node:*` imports — no-node-imports test scans `tooling/`):
`regen [--check] [--only <path>]`. Default: run every generator whose path is conflicted, stale or `--all`; with no flag run
all (they are idempotent and each skips writing when unchanged). `--check` runs every generator in check mode where one exists
(`docs:check`, `sdk:gen --check`) and fails listing the stale paths plus "run node --run regen". Print one line per generator:
`docs/reference: updated operations.md` / `unchanged`. Exit non-zero if any file still contains markers after its generator ran.

A5. Conflict magnets: `docs/src/reference.ts` — delete the count sentence from `operationsPage`, `commandsPage`, `configPage`
(keep the second half of each sentence: how to get the schema / help). `packages/sdk/src/generate.ts` — emit
`exposedOperationIds` one string per line. Regenerate; the diff of `docs/reference/*.md` must be exactly the line-5 change.

A6. `catalog.json` out of VCS: `docs/src/main.ts` writes it to `docs/site/src/generated/catalog.json` (already ignored tree)
and stops listing it in `reference`; `docs:check` keeps validating the catalog in memory (it already builds `catalog` from the
registry — the file comparison goes away). Update `docs/README.md` table row and decision 3, `docs/catalog/README.md`.
`jj file untrack` is the lead's job at landing (state-changing).

A7. CI: replace `docs:check` + `sdk:gen -- --check` steps with `node --run regen -- --check` (one step, same coverage).

Tests: A1 unit test; `node --run regen` twice → second run prints all `unchanged` (idempotence); inject a jj conflict into
`docs/reference/operations.md` by hand → `regen` rewrites it and `docs:check` passes.

Traps: `docs:build` still must refresh reference (people run it); keep the shared function. The quick-start and render-parity
generators are tests — slow and loaded-machine sensitive; give them `--only`, and run them in `regen` only when their path is
conflicted or listed stale by its own test, not by default (open question 1). `pnpm install --lockfile-only` may pick newer
versions for a dep a stack *added*; that is the same as what `pnpm add` did in the stack, acceptable.

## Chunk B — `node --run land <workspace>` (flash-2)

B1. **Every jj write goes through one helper** `tooling/land/jj.ts`:
`write({ args, verify })` runs `jj <args>`, fails on non-zero exit *or* any stderr line matching `index.lock|Error|Concurrent
modification|stale`, then runs `verify` (a read-only `jj log … -T` query) and fails with the command, stderr and the observed
value when the postcondition is false. Never `>/dev/null`. Reads use `--ignore-working-copy`.

B2. Pipeline (each step a postcondition):
1. `queue.ts`: take an exclusive lock `<repo>/.jj/land.lock` (mkdir-atomic, pid + start time, stale after the pid dies); a
   second `land` waits in FIFO order (`.jj/land.queue`). Option: dogfood `integrations.enqueue` later (open question 5).
2. `jj git fetch` → verify `main@origin` resolved commit equals `git ls-remote origin main`.
3. tip = `latest(::<ws>@ ~ empty())`; verify one commit, `divergent() & (main@origin..tip)` empty, no description in the stack
   matching `^(wip|)$` or a non-Conventional title → refuse before rebasing.
4. `jj rebase -s roots(main@origin..tip) -d main@origin` → verify `main@origin & ::tip` non-empty **and** tip's commit id
   changed (or was already on main).
5. For every commit in `main@origin..tip`: `jj restore --from main@origin --to <c> <generated paths touched or conflicted>` →
   verify `jj resolve --list -r <c>` lists no generated path. Remaining conflicts → stop, print them.
6. `jj new tip` in the land workspace; `pnpm install --frozen-lockfile` after `regen` fixed the lockfile; `node --run regen`;
   if the working copy changed, `jj squash --into tip` (no separate `chore:` commit; open question 2) → verify `@` empty and
   tip's tree contains the regen.
7. Gates (`gates.ts`), each parsed structurally, not grepped: typecheck exit code, lint, fmt:check, `regen --check`,
   `map --check`, `features:check`, affected tests (Chunk E) — all in parallel where CPU allows, sequential output.
8. `jj bookmark set main -r tip` → verify `main` = tip. `jj git push --bookmark main` → verify with a fresh `jj git fetch`
   that `main@origin` = tip **and** `git ls-remote` agrees. Any mismatch: print `PUSH_MISMATCH` with both ids, exit 5.
9. Only after a verified push: forget the agent workspace and delete its folder (today's script deletes it *before* the
   rebase, so a failed land loses the working copy path).

B3. Output: one JSON line per step (`{step, ok, ms, detail}`) plus a final human line; exit codes per failure class (keep
1 no tip, 2 conflicts, 3 bad description, 4 rebase, 5 push).

Tests: `tooling/land/test/jj.test.ts` against a throwaway `jj git init` repo in a temp dir (real jj, no mocks):
(a) `describe` while `.git/index.lock` exists → `write` fails and names the lock (must fail today with the plain shell);
(b) rebase onto a missing revision → fails at verify; (c) bookmark set + push to a local bare remote → verified; push to a
remote whose `main` moved meanwhile → `PUSH_MISMATCH`. (d) A divergent change in the stack → refused at step 3.

Traps: jj snapshotting in the land workspace while gates write files (regen) — all jj calls after step 6 must run in that
workspace, never `-R` another. `jj restore` on a commit another workspace holds as `@` rewrites it: check
`working_copies()` and refuse (AGENTS.md version control 4).

## Chunk C — byte-stable recordings and screenshots (flash-3)

C1. `apps/cli/test/scrub.ts`: default scrubbers applied by `recordOutput` after the caller's pairs:
1. UUIDs (`[0-9a-f]{8}-[0-9a-f]{4}-…`) → `<id-1>`, `<id-2>`… numbered by first appearance in the transcript (keeps "same run
   mentioned twice" visible). Same for ULIDs/short hex ids if the README lists them.
2. `os.tmpdir()` realpath and `/private/var/folders/...`, `/tmp/maocode-*` → `<scratch>`.
3. Epoch millis (13 digits) → `<ms>`; durations `\d+(\.\d+)?\s?ms` → `<ms>` only in lines the caller marks (do not blanket).
4. Re-pad: when a scrubbed token sat inside a column-aligned block (≥2 consecutive lines sharing a column gap), recompute
   padding after scrubbing so width does not depend on the id. Test with a two-row table holding ids of different lengths.
Failing test first: feed the last `budgets-session.txt` diff pair through `recordOutput`; today the outputs differ.

C2. Fixed clock under `MAOCODE_SCREENSHOTS=1`: recordings boot with `TestClock`-like `Clock` layer set to
`2026-01-01T00:00:00Z` advanced only by the test (the budgets forecast reads `Clock`; confirm, else open question 3).

C3. Ids: add `Ids` service (`packages/runtime-contracts`?) — **not in this chunk**: 82 call sites. C1's ordinal scrubbing makes
it unnecessary for text. Keep as a later M-sized codemod if screenshots show ids.

C4. Event race: `mao chat new` prints `[run activity …]` lines only for events after its subscription. Root cause to confirm:
the renderer subscribes after `runs.start` returns. Fix: subscribe first, or replay `runs.timeline` for events before the
subscription cursor. Regression test: a run that completes before the subscriber attaches still prints every activity line.

C5. Screenshots: `apps/web/test/screenshot-write.ts` `writeScreenshot({ page, file, ... })`: take the PNG into memory, decode
the committed one (Playwright already ships a comparator; or `pixelmatch` + `pngjs`, both tiny, check lockfile), and write
only when `diffPixels / total > 0.001` or dimensions differ. Same helper in `verification/src/scratch/drive.ts`. Under
`MAOCODE_SCREENSHOTS=1` it reports `kept|rewritten <file> (<ratio>)`.

Tests: two renders of the same page → second `kept`; a 1-px change in a CSS color → `rewritten`.
Traps: fonts differ across machines (CI Linux vs macOS) — threshold must absorb antialiasing; record which OS wrote a baseline.

## Chunk D — pins (flash-4)

D1. `map --fix` (`verification/src/scratch/feature-map.ts`): rewrite the `operations` and `definedIn` cells of existing rows
from the registry (they are pure registry data); for an unmapped namespace, append a row in sorted position with `cli` and
`evidence` cells `TODO` — `map --check` still fails on `TODO`, so the human decision (how a user reaches it, which evidence)
stays a gate, only the typing goes. Do not pad columns (padding makes every widened cell rewrite the whole table); if the
format check requires padding, compute it in `--fix`.

D2. `sorted-pin` rule (`tooling/antislop/maocode/index.mjs`, an Oxlint JS plugin, not ast-grep): an array or object literal
whose leading statement carries a `// pin: sorted` comment must be in byte order; the rule names the first pair out of order
and fixes it with `oxlint --fix` unless a comment inside the span explains an entry (Oxlint 1.95 supports a JS plugin fix
through `meta.fixable: 'code'`). D2a, the rule, landed 2026-11-30; D2b, the sort window, adds the marker and sorts
`clientOperations`, `adminOperations`, `uiOperations`, `guestOperations` (`exposure.ts`), the four lists in
`remote-coverage.test.ts`, `guest` in `guest-exposure.test.ts`, `adapters`/`processReaders` in `no-node-imports.test.ts`. Pure reorder: test that `new Set(before)` equals `new Set(after)`.
Autofix is the sort.

D3. Classification (the decision table; executor implements only D1, D2):

| Pin | Decision | Why |
| --- | -------- | --- |
| `exposure.ts` groups, `guest-exposure`, `remote-coverage`, `spaces-/portals-exposure` | review pin, sorted | every entry is a permission grant; a generator would grant silently |
| `no-node-imports` `adapters`/`processReaders` | review pin, sorted | each entry is an architecture exception with a written reason |
| `feature-map.md` ops/definedIn cells | derived (`map --fix`) | pure registry data |
| `feature-map.md` cli/evidence cells, new row | review pin | the decision the check exists to force |
| `features.json` proof test titles | partly derived | `features:check --fix` follows a renamed test only when the file has exactly one unreferenced title and the old one is gone; otherwise fails as today |
| `builtins-baseline.json` | derived (`--update` already in conformance, `MAOCODE_CONFORMANCE_UPDATE`) | add to `regen` list? no — a shrinking baseline is progress, a growing one is a regression; keep manual |
| `apps/tui/test/__screens__/*` listing slash commands / palette | derived (regen) | registry snapshot |
| `apps/web/test/palette.test.ts` rows | keep | asserts ranking behaviour on a fixed fixture, not the registry |
| `command-table.ts` entries | keep, sorted by command | hand-written commands are code |
| `builtins.ts` registration list | later: derive from `plugins/*/package.json` field (M) | each new plugin edits import + list; open question 6 |
| doctor checks list | keep | product decision per check |

## Chunk E — load-aware timeouts and affected tests (after B)

E1. `tooling/land/affected.ts`: changed files = `jj diff -r 'main@origin..tip' --name-only`; tests =
`pnpm exec vitest related <files> --run --project unit --project system` plus a fixed always-run set (`no-node-imports`,
`docs-current.system`, `obvious:check`). Any change to `vitest.config.ts`, `package.json`, `pnpm-lock.yaml` or
`packages/runtime/src/**` → full suite (fan-in too high).

E1 amended 2026-11-28 (`tooling/land/selection.ts`): a land runs `--project unit` and the `no-node-imports` always-run
test on this machine, never the system suite, which spawns real CLIs, real jj repositories and a browser and once
exhausted the file descriptors of a laptop. The system project and its `docs-current.system` always-run test go to the
configured remote workers as shards (`remote-system` gate, one shard per worker) or stay with CI with a printed note;
`--local-heavy` puts them back on this machine and says how much load that is.

E2. Timeouts: one env `MAOCODE_TIMEOUT_SCALE` (default 1). `vitest.config.ts` multiplies `testTimeout`/`hookTimeout`; a helper
`timeoutMs(ms)` (in the test harness package the repo already shares) multiplies explicit per-test timeouts. The land tool
sets the scale from load: `max(1, loadavg1 / cpus)` capped at 5, read via `Host` (no new `node:os` reader). A failure under
scale >1 reruns the failing *file* alone at scale 1: pass alone → land fails anyway with `FLAKY_UNDER_LOAD <file>` (the commit
is not proven), and the file goes to the report the lead triages; deterministic outcome, no silent pass.

Tests: config unit test that scale 3 gives 6 000 ms; affected-set unit test on a fixture file list.

## Other opportunities (ranked by hours saved × frequency)

| # | Opportunity | Impact | Effort | Deterministic |
| - | ----------- | ------ | ------ | ------------- |
| 1 | `land` tool with verified jj writes, lock, post-push fetch (B) | ~2 h/day of re-lands, plus bad pushes | M | yes |
| 2 | `regen` + restore-from-main across the stack (A) | ~1.5 h/day (51 regen commits/week, each a hand restore) | M | yes |
| 3 | Drop count lines, one id per line (A5) | removes most reference conflicts | S | yes |
| 4 | Recording scrubbers + fixed clock + event-race fix (C1-C4) | stops artifact churn and false review diffs | M | yes |
| 5 | Affected tests + timeout scale (E) | shorter gates, no 180 s blanket timeout | M | partly (flake triage stays human) |
| 6 | `map --fix` for ops cells (D1) | every new op edits the map by hand | S | partly (row decision manual) |
| 7 | Sorted review pins + lint (D2) | conflicts in exposure/no-node lists | S | yes |
| 8 | Screenshot threshold writer (C5) | no byte-only PNG churn | S | yes |
| 9 | `docs:check --fix` stubs `docs/catalog/<id>.md` from a template for a new built-in | one hand file per plugin | S | partly (prose) |
| 10 | ast-grep autofix for the `@effect/platform-node` barrel (rule exists in `.oxlintrc.json:97`, no fix) | small, frequent | S | yes |
| 11 | Lint rule: every settings schema field has `.annotate({ description })` with autofix stub | partly | S | partly |
| 12 | `catalog.json` out of VCS (A6) | 14.5k-line file stops appearing in diffs | S | yes |
| 13 | Derive `builtins.ts` registration from package manifests | one edit per plugin | M | yes |

## Lead decisions

## Open questions

1. Should `regen` with no flags also re-record the quick-start transcript and render-parity (slow test runs), or only when those
   paths are conflicted? Recommended: only when conflicted or `--all`; CI `regen --check` covers staleness via their tests.
2. Squash the regen into the stack's tip (recommended: main stays one commit per change, each green) or keep a separate
   `chore: regenerate` commit (today)? Intermediate commits of a multi-commit stack will have stale generated files either way
   (they are restored from main); acceptable for bisect?
3. Does the budgets forecast read Effect `Clock` (fixable with a layer) or `Date.now()` (needs a code change)? Not checked.
4. Which test owns `apps/tui/test/__screens__` and what is its update flag? Not found in this pass.
5. Dogfood `plugins/integration-queue` as the merge queue (one `mao integrations enqueue` per agent) instead of a lock file?
   Better story, more moving parts; lock file first.
6. `builtins.ts` derivation: is the hand order in `builtins.ts` semantically meaningful (boot order), or can it be sorted?
7. `catalog.json` removal: does any external consumer (site builder hosted elsewhere, release job) read the committed file?
   `rg` found only `docs/src/*` and docs READMEs.
8. "Settings-description registry notes": which test pins them? Not located; D3 row 11 assumes a lint rule is wanted.

## Lead decisions (2026-11-26 23:50)

1. Regen output folds into the stack's top commit. Middle commits may carry stale generated files; `regen --check` gates only the top.
2. `docs/reference/catalog.json` leaves version control (gitignored, built by the docs build). Nothing outside `docs/` reads it.
3. The merge queue is a lock file first (`tooling/land`). Using the integration-queue plugin is a later step, recorded in plans/31.
4. Exposure and no-node-imports pins stay manual but sorted, with a lint autofix. They are never generated.
5. Dispatch order: A (regen), B (land) and C (recordings) in parallel, on disjoint files. Then #6 (`map --fix`), #7 (sorted pins), #9 (stubs and autofixes) after A lands.

## Lead decisions (2026-11-29, D1)

1. `map --fix` writes the registry columns **in place**: a row's operations cell is replaced and keeps the padding the file already uses, the table is never re-padded, and rows keep the order the merge gave them (the committed map is not strictly sorted by feature, so a sort would rewrite every row). A second run reports `no change`.
2. A namespace two rows claim stays untouched: `sideChat` lists `threads.side.*` on purpose, and only a person knows how the two rows split. One owner gets its missing operations written; a row whose namespaces all left the registry keeps its cell so `--check` reports it as stale.
3. The fix stages `| <namespace> | TODO | <its operations> | TODO | TODO |` for a namespace no row claims, at its sorted position, and `--check` fails on a `TODO` cell: the registry answers the operations, a person answers where it is defined, how a user reaches it and which evidence proves it.
4. A conflict is unwrapped, not solved per hunk: marker lines go, a `%%%%%%%` section's `+`/`-`/` ` prefixes go, a `|||||||` base section drops its lines, and the line union is then parsed — so both stacks' rows survive. `definedIn` is not registry data (finding 1 above), so it is not written.
