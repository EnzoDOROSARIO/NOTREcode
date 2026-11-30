# dogfood V27: maocode's agent builds the `/discover` TUI screen from its recipe (2026-11-30)

A dogfood session on the Mistral Vibe runtime in this worktree (`gv27-dogfood-discover`, off `main@origin` at `jj:b135b59e2960`).
The supervisor wrote the TUI recipe for `plugins/discovery`, pasted it verbatim into a fresh agent's first message (one child
agent, its own empty context, no repository instructions beyond the one paragraph the spawn carried) and then landed what
the agent produced. Everything the agent wrote is in this landing; this file is the report.

**The recipe (the seam), verbatim as the agent received it.** It was the agent's only specification: no paths outside it,
no supervision during the pass.

```text
# TUI recipe: a `/discover` screen for plugins/discovery

Repository: /Users/astahmer/wt/gv27-dogfood-discover (branch gv27-dogfood-discover). Follow this recipe exactly; do not ask questions.

## The screen
id `discover`, title `Discover`, slash `discover`. It answers three questions about public discovery: what this installation publishes (`discovery.list`), a search across known peers (`discovery.search`, on the typed filter query), and Revoke a publication (`discovery.revoke`, on a second press). Publishing stays a command: this screen never publishes.

## Steps
1. `plugins/discovery/package.json`: add `./tui/discover`: `./src/tui/discover.ts` to `exports`, `@maocode/cli-plugin: workspace:*` to `dependencies`, and a `maocode.tui` row `{ "screen": "discover", "title": "Discover", "slash": "discover", "module": "./tui/discover", "operations": ["discovery.list", "discovery.search", "discovery.revoke"] }`. Shape: `plugins/side-chat/package.json`. Run `pnpm install --offline` so the workspace link exists (it touches this importer's block in pnpm-lock.yaml only).
2. `plugins/discovery/src/tui/discover.ts`: a `ScreenSpec` default export, like `plugins/side-chat/src/tui/side-chat.ts` (contract in `packages/cli-plugin/src/tui.ts`). Decode each operation's output with Effect Schema through `ScreenSpecs.decode`; no `as unknown as`.
   - load: `discovery.list` with `{ includeRevoked: true }`.
   - rows: one row per entry, a section per kind; the label shows verified/revoked and kind and name; the detail shows the ref, when it expires and the tags/operations counts.
   - empty row when nothing is published: key `nothing-published`, its detail names the commands that publish something (`mao config set discovery.publish '["agent"]'`, then `mao tool discovery.publish kind=agent name=… ref=…`), and `r` on it refuses with that same sentence.
   - filter: `discovery.search` with `{ query }`; its rows are the answer's entries (local first, then peers) plus one row per source that could not answer; an empty query shows the load's rows again; no match shows one row naming `esc`.
   - action `r` "Revoke this publication": `discovery.revoke` with `{ id, confirm: true }`, `confirm: true`, `after: 'result'`, and a `format` that says which entry was withdrawn and that peers drop it on their next search. It refuses (throw an Error naming the next step) on the empty row and on a row that is already revoked.
   - Never call `discovery.peerSearch`: that is the peer-facing server operation.
3. `apps/tui/test/screen-discover.test.ts`: a new frame test copied from `apps/tui/test/screen-side-chat.test.ts:1-60` and driven like `apps/tui/test/screen-config.test.ts` (which shows the `/` filter). Real kernel, no mocks, no fixed sleeps. Boot on `scratchHome({ plugins: { builtin: { inbox: { enabled: false }, discovery: { enabled: true, config: { publish: ['agent', 'skill'] } } } } })`, then `connection.invokeEncoded('discovery.publish', …)` twice to seed two entries. Prove: `/discover` resolves and lists both; `/` filters through `discovery.search` (a query matching one entry shows one row; a query matching nothing names `esc`); `r` twice revokes one and the list then shows it revoked; `r` on the revoked row refuses with a sentence; the same rows at 120x40. Snapshots go to `apps/tui/test/__screens__/flow-discover-*.txt` (80x24 and 120x40).
4. `node --run regen` regenerates `apps/tui/src/app/screens.gen.ts`; never hand-edit it.

Write the test first, run it on unchanged code, and record that failure: that is the red.

## Checks (focused only, never a full suite)
`pnpm exec vitest run apps/tui/test/screen-discover.test.ts`, `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`.

## Limits
Touch only: `plugins/discovery/src/tui/discover.ts` (new), `plugins/discovery/package.json`, `apps/tui/test/screen-discover.test.ts` (new), `apps/tui/test/__screens__/flow-discover-*.txt` (new), and the regenerated `apps/tui/src/app/screens.gen.ts`. No commits, no pushes, no git stash. No `node:*` imports (string fixtures included), no `as unknown as`, no mocks, no fixed sleeps, never raise a lint cap or a budget, never hand-edit a generated file.

## Report back
Which steps you completed; the red output; the green output; each gate's result; and every place the recipe was wrong, missing or ambiguous — that list is as important as the code.
```

**How far the agent got with the recipe alone.** All four steps, in one pass, with no question to the supervisor: the manifest
row, a 209-line screen module, a 227-line frame test, `node --run regen`, and every gate green on its own run. It reproduced
the red before the fix, it read `packages/cli-plugin/src/tui.ts` for the contract and `plugins/side-chat`/`plugins/config`
for the two test idioms the recipe named, and it respected every limit except the three the recipe did not know it needed
(frictions 1–3 below). It left two things out that the recipe implied but never put in the proof list: the empty-installation
row and its refusal (friction 6), which the supervisor added as the test's second case, and the `when` guard the other
screens carry (friction 9).

**What landed.**

- `plugins/discovery/src/tui/discover.ts` (new, 209 lines): `discoverScreen`, a `ScreenSpec` whose `load` is `discovery.list`
  (`includeRevoked: true`), whose rows are one per entry with a section per kind (`✓`/`✗`/`!` + `kind · name`), whose `filter`
  is `discovery.search` with the typed query, and whose one action `r` runs `discovery.revoke` after a second press. Three
  refusals carry the next step as a sentence: the empty row (naming the opt-in and the publish command), a peer row that could
  not answer, and a row already revoked (naming what publishes it again). `discovery.peerSearch` is never referenced.
- `plugins/discovery/package.json`: the `./tui/discover` export, the `@maocode/cli-plugin` dependency and the `maocode.tui` row.
- `apps/tui/test/screen-discover.test.ts` (new, 2 cases) and eight frames in `apps/tui/test/__screens__/flow-discover-*`
  (80x24 and 120x40, light-on-dark as the TUI draws it).
- The three files a screen needs that no recipe named: `apps/tui/package.json` (one dependency), the `plugins/discovery`
  importer block of `pnpm-lock.yaml`, the regenerated `apps/tui/src/app/screens.gen.ts`, and the re-recorded
  `apps/tui/test/__screens__/palette-query-80x24.txt` (a 31st screen shifts the palette's fuzzy ranking by one row).

**Red first, on unchanged code** (the agent's own run, before the screen module existed; `/discover` fuzzy-matched the
`discovery.list` tool row, so the seed publishes were proved by the frame that replaced the screen):

```text
$ pnpm exec vitest run apps/tui/test/screen-discover.test.ts
 FAIL  unit  apps/tui/test/screen-discover.test.ts > the discover screen > lists what this installation publishes, …
Error: no frame showing the published entries after 10 s; last frame:
┌─ threads 0 ──────────┐┌─ new thread ─────────────────────────────────────────┐
│/┌─ discovery.list ─────────────────────────────────────────────────────────┐ │
│ │ skill  release-notes  release-notes  until 2026-12-01T04:03:44.051Z      │ │
│ │ agent  reviewer  reviewer  until 2026-12-01T04:03:44.049Z                │ │
│ │ ↑↓ scroll · c copy · [esc] close                                         │─┘
```

The supervisor re-proved the recipe's destructive-key rule separately: with `confirm: true` changed to `false` in the screen's
one action, both cases fail on the two-press assertions (`a withdrawal says it takes two presses`, and the empty row's
`the armed empty row`), and the file was restored byte-for-byte. A revocation is one key away only if that assertion goes.

**Green, and the gates.**

```text
$ CI=true pnpm exec vitest run apps/tui/test/screen-discover.test.ts \
    apps/tui/test/screens.test.ts apps/tui/test/screens-registry.test.ts \
    apps/tui/test/key-help.test.ts apps/tui/test/core-screens.test.ts
 Test Files  5 passed (5)      Tests  72 passed (72)

$ CI=true pnpm exec vitest run plugins/discovery
 Test Files  2 passed (2)      Tests  6 passed (6)

$ node --run typecheck        → typecheck: whole repository (pnpm-lock.yaml is outside every workspace package)
$ node --run lint             → oxlint: 0 errors, 917 warnings within caps; knip: 493, all within caps; no cycles
$ node --run fmt:check        → All matched files use the correct format.
$ node --run regen -- --check → regen: every generated file is current
$ node --run features:check   → exit 0; the same discovery/…-cli and workspace-jj/members/team warnings as main@origin
```

**Model, time and tokens, as the runtime reports them.** Model `deepseek-v4-1-flash-1017` on the Vibe runtime (`meta.json`);
the session's own counter reads `contextUsage: { inputTokens: 101098, cachedInputTokens: 100352, outputTokens: 369,
totalTokens: 101467 }` at the end of the landing, over 76 minutes wall-clock for the whole order. The agent's pass was about
eight minutes of that (its first file is stamped 05:06 and its last 05:11); the runtime has no per-child counter, so the
agent's own tokens are not separable from the supervisor's — both ran as one Vibe session.

| #  | Friction                                                                                                                                                                                                                                                                                                                                                                                        | Severity | Evidence                                                                                                                                                                 | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                                                                                    |
| -- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | A new TUI screen cannot load without a dependency the recipe and the order's `Own:` list both omit: the generated `import('@maocode/discovery/tui/discover')` resolves only because `@maocode/tui` declares the plugin (`Cannot find package '@maocode/discovery'` on the screen's first frame otherwise). Three files outside `Own:` were needed: `apps/tui/package.json`, the plugin's `pnpm-lock.yaml` importer block, `apps/tui/src/app/screens.gen.ts` | High     | `apps/tui/src/app/screens.gen.ts:17`; `apps/tui/package.json:30`; the failed frame the agent hit before adding it                                                          | The TUI recipe names all four paths a screen implies, and every screen order's `Own:` lists them; or `node tooling/plugin-surfaces/main.ts` prints the workspace dependency its generated import needs and the order copies that list. Seam: the generator's own output, not the plugin.                                                                                        |
| 2  | `pnpm install --offline` fails in this fleet shell: `CI=true` makes pnpm default to `--frozen-lockfile`, so the recipe's own step dies with `ERR_PNPM_OUTDATED_LOCKFILE … in importers["plugins/discovery"]: 1 dependency was added`. The agent had to guess `--no-frozen-lockfile`                                                                                                          | Medium   | `pnpm install --offline` output in the agent's report; `.npmrc`; the shell's `CI=true`                                                                                     | Say it in the recipe: `pnpm install --offline --no-frozen-lockfile` (the brief already says "that importer block only"), and mention it in any order that adds a workspace dependency. Seam: the order text.                                                                                                                                                                   |
| 3  | New frame snapshots cannot be recorded when `CI` is set: `toMatchFileSnapshot` reports `Snapshot … mismatched` with `expected: undefined` instead of writing the file, which reads as a wrong assertion rather than a missing recording                                                                                                                                                          | Medium   | `apps/tui/test/screen-discover.test.ts:29` (the snapshot helper); this shell's `CI=true`; the first green run needed `env -u CI`                                             | One line in the recipe and in `apps/tui/README.md`: record frames with `env -u CI pnpm exec vitest run <path>`, then re-run with `CI=true`. Seam: docs, or `vitest.config.ts` setting `snapshotOptions.updateSnapshot` for local runs.                                                                                                                                         |
| 4  | A screen's row detail and its refusal line are cropped, never wrapped, at 80 columns: the empty row's sentence cuts at `…installation yet: al…`, and the refusal the second `r` produces cuts before it names `discovery.publish` — the recovery path is on screen in the model and invisible in the frame                                                                                                                                                     | Medium   | `apps/tui/src/app/view.ts:539` (`Text.fit(' ! ' + overlay.error)`) against `view.ts:89` (`Text.wrap` for `model.error`); `apps/tui/test/__screens__/flow-discover-empty-80x24.txt` | Wrap the overlay error into the two lines it has room for, as the run error already does, and let a `ScreenRow.detail` wrap to two rows. Two call sites in one file; the alternative is a screen whose sentences are short enough for 46 columns, which no plugin author can know.                                                                                              |
| 5  | The recipe never says how a snapshot survives per-run ids and clock stamps, so every screen test reinvents the fold — this one carries three regexes, including a stamp the narrow row crops mid-way (`… 04:07 UT…`)                                                                                                                                                                          | Low      | `apps/tui/test/screen-discover.test.ts:22-27`; the same fold in `apps/tui/test/screen-side-chat.test.ts:18-21` and `screen-drops.test.ts:23`                        | Export one `frameSnapshot(name, seen)` from `apps/tui/test/harness.ts` that folds uuids and minute stamps, and have the recipe name it. Seam: the shared test harness, not each screen.                                                                                                                                                                                       |
| 6  | The recipe's proof list omitted the empty row it asked for, so the agent implemented it and left it unproven; the supervisor added the second case. Nothing about the recipe made that gap visible                                                                                                                                                                                               | Medium   | `apps/tui/test/screen-discover.test.ts:176-227` (the case added after the agent's pass); the recipe's step 3                                        | The recipe's step 3 lists one assertion per behaviour it names in step 2 ("the empty row names both commands and refuses with that sentence"), the way the port-a-module recipe asks for one assertion per old behaviour. Seam: the order/recipe text.                                                                                                                       |
| 7  | `discovery.search` is the filter operation but it is a `mutation` that reaches the network, so with peers configured the TUI issues one signed peer search per keystroke; the screen obeys the recipe and the contract's own "runs only when the user asked"                                                                                                                                    | Medium   | `plugins/discovery/src/contracts.ts:158` (`kind: 'mutation'`); `plugins/discovery/src/tui/discover.ts:192` (`filter.operation`)                                          | Split the read: a query-kind `discovery.matches` over the local index for the filter, and `discovery.search` on Enter as an explicit action. Seam: a new query operation beside `discovery.list`; the screen's `filter.operation` then names it and no other channel changes.                                                                                                  |
| 8  | The verification feature map knows nothing about the new screen, and the recipe does not ask for it: `features:check` exits 0 with no `discovery` tui row, so a golden-rule-9 feature lands with no evidence map entry — and `verification/` is outside every screen order's `Own:`                                                                                                              | Medium   | `node --run features:check` (exit 0, no discovery tui row); `verification/` (the map)                                                                                      | End the TUI recipe with "add the screen to the feature-map row whose operations it reads, with this frame path as its evidence", and name the map file in the order's `Own:`. Seam: the map, plus the recipe text.                                                                                                                                                              |
| 9  | The other screens carry a `when` guard so a remote connection that does not expose the read never lists them; the recipe did not mention it and the agent's screen had none until review                                                                                                                                                                                                        | Low      | `plugins/drop/src/tui/drops.ts:179`, `plugins/goals/src/tui/goals.ts:89` against the agent's version of `discover.ts`                                                     | One line in the recipe: "`when: model => model.channel === 'local' \|\| (model.tools ?? []).some(tool => tool.operation === '<load op>')`", as every local-only screen does. Seam: recipe text.                                                                                                                                                                               |
| 10 | `.tmp/briefs/e/dogfood-e5.md`, the brief the order cites for the dogfood rules, does not exist in an executor worktree, so the session rules came from the order alone (K23 §5, U30 §5 — still unfixed)                                                                                                                                                                                         | Low      | `cat .tmp/briefs/e/dogfood-e5.md` → no such file                                                                                                                         | Ship the rules in the order, or commit the brief under `plans/work/`. Seam: order text.                                                                                                                                                                                                                                                                                       |
| 11 | The order's `Own:` list cannot satisfy the order's own rule 4: a new `plans/work` file needs a row in `plans/work/README.md`, which `Own:` does not name (U30 §6, unfixed)                                                                                                                                                                                                                      | Low      | this order's `Own:` against its rules; the row added for this file                                                                                                       | Name `plans/work/README.md` in `Own:` for every dogfood order. Seam: order text.                                                                                                                                                                                                                                                                                               |
| 12 | `node --run regen` reports "updated" for `docs/reference/*.md` on every run although the bytes never change, so a screen order cannot tell a real doc regeneration from noise                                                                                                                                                                                                                   | Low      | the regen output in the agent's report; `git status` clean for those paths                                                                                                | Have `tooling/regen` skip a file whose content is unchanged before logging it. Seam: the regen runner.                                                                                                                                                                                                                                                                          |

**Fit.** The seam held: the recipe names a contract and two neighbouring screens, and a fresh agent turned them into a working
screen of declared data — no new operation, no mock, no shell. The friction is all around the recipe's own blind spots (the
four paths a screen needs, the recording flag, the proof list, the feature map) and around the two places the TUI view cannot
express what a screen wants to say at 80 columns: a detail line that crops and an error line that crops. Frictions 1–3 and 6
are the ones that cost the agent real time; fixing them in the recipe is cheaper than any code change here.
