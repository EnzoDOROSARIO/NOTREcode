# Proof automation: generated evidence for uncovered surfaces (DECIDED, 2026-12-05)

Owner request (2026-12-05): `node --run features:check` warns about ~356 user-visible surfaces with no evidence block
(golden rule 9). "Do it, and we should have a way to automate this."

## 1. What the check counts today

1. Each `plugins/<id>/features.json` feature declares `surfaces`. For `web`, `cli` and `tui` the check asks for an
   `evidence.<surface>` block (`SurfaceEvidenceRules`: web = a scene + desktop/phone captures, tui = two snapshot
   sizes, cli = one recording). A feature without `evidenceVersion: 1` gets an `uncovered` advisory per missing block.
2. At `main@origin` (`be228c22`): 356 uncovered surfaces — 176 cli, 160 web, 20 tui — across 108 catalogs; only 9
   catalogs carry any evidence block.
3. Why they lack it (measured, not guessed):
   1. cli: 160 of 176 already name a hand recording in the legacy `proof` list; 16 have none. Every one names
      operations, and the CLI is generated from those operations.
   2. web: all 160 name a legacy screenshot pair, but 118 belong to a plugin that declares no scene
      (`plugins/*/ui/scenes.ts` exists for 15 plugins), so they can never satisfy the scene rule.
   3. tui: 20 features whose plugin has `apps/tui/test/__screens__/flow-<plugin>-*` snapshots that nobody named.
4. The data to produce evidence already exists: the exposed-operation table
   (`apps/cli/src/exposed/builtin-operations.gen.ts`: id, query/mutation, read-only, input schema, CLI path) and
   `exposedPlan` (the generated command paths); `ui.contributions` (panel kinds and Settings sections per plugin, each
   with a palette row `action:panel.open:<kind>`); the scratch instance (`verification/src/scratch`, sealed home,
   scripted model) and its capture writer (`writeScreenshotReported`, 0.1 % threshold, so a refresh is not a diff).

## 2. Design

1. **One command.** `node --run proofs:generate` (`verification/src/proofs/main.ts`) boots one scratch instance, records,
   captures, writes the index and tears down. `--only cli|web|tui` narrows it; `--check` regenerates nothing and fails
   when the index is stale against the catalogs (a feature added, an artifact missing). Idempotent: recordings are
   scrubbed (`<scratch>`, `<id>`, `<time>`, ports) and written only when the text changed; captures go through the
   threshold writer.
2. **Declared as data (golden rule 16).** `verification/src/proofs/inputs.json` names what the generator may run beyond
   its default: `invoke` gives safe argv for an operation whose input is required or which is a mutation, `skip` keeps
   an operation's invocation out with its reason (a query that starts a provider CLI, output that varies per run), and
   `panels.skip` keeps a panel kind out with its reason. Nothing undeclared is special-cased in code.
3. **CLI evidence, per operation** (`apps/cli/artifacts/generated/<op-id>.txt`): the `mao <path> --help` screen, then —
   only for a read-only query with no required input, or an operation `invoke` declares — one invocation on the
   scratch home. Mutations never run unless declared. A feature's cli evidence is the recordings of its exposed
   operations.
4. **Web evidence, per panel kind** (`apps/web/artifacts/generated/panel-<kind>-{desktop,phone}.png`): the real app at
   1280×800 and 390×844, palette → `action:panel.open:<kind>`, wait until the URL names the kind and the panel body is
   loaded, capture. A thread-scoped kind opens on a scratch thread the generator creates. A plugin with no panel kind
   but a Settings section gets `settings-<section>-{desktop,phone}.png` through the `?settings=` deep link. A feature's
   web evidence is its plugin's captures. The scene harness stays the path for fixture-driven states; a generated
   capture is the real app on an empty scratch home, and says so in the index (`from: panel:<kind>`).
5. **TUI evidence, derived** (no instance): a plugin's `flow-<plugin>*` snapshots, the first 80×24 and the first
   120×40 (or any two sizes), named in the index.
6. **The index** `verification/features/generated.json`: `{ "<plugin>/<feature>": { cli?, web?, tui? } }`, each a list of
   repository paths plus its source. Sorted keys, written only when changed.
7. **features:check counts it.** An un-migrated surface whose gap the generated entry fills is `generated` (advisory,
   reported in its own count), not `uncovered`. A generated path that does not exist is `broken`. A migrated feature
   (`evidenceVersion: 1`) still owes its hand evidence block: generated captures never satisfy the scene rule there.
8. **Ratchet.** `verification/features/surfaces-cap.json` `{ "uncovered": N }`: the check fails when the uncovered count
   exceeds N; `features:check --write` lowers it, never raises it (like `tooling/lint-ratchet`).
9. **Where it runs.** The instance boots, `mao` spawns and Chromium make it a heavy run: cachyos through
   `remote-test.sh` (`MAOCODE_SCREENSHOTS=1` for captures), then the artifacts are copied back and committed. Captures
   are looked at before commit; a blank or broken one is a harness bug fixed in the generator, never committed.

## 3. Rejected

1. Counting the legacy `proof` screenshots/recordings as evidence: cheapest, but it hides the 118 web features that can
   never meet the scene rule and produces nothing new. The generated index can be promoted into hand evidence blocks
   later.
2. Writing the evidence into each `features.json`: those files are hand-authored; a generator rewriting 108 of them on
   every run is churn and merge pain. The index is one generated file.
3. A scene per panel kind: scenes need a fixture and an island per plugin; nothing to derive them from.

## 4. Progress

| Step | State |
| ---- | ----- |
| plan | done |
| generator + index + check + ratchet + tests | done (`verification/src/proofs`, `verification/test/proofs-plan.test.ts`, `features.test.ts`) |
| cachyos run, artifacts, sample review | done: 270 recordings, 43 targets × 2 captures, 4 TUI pairs; uncovered 357 → 152, cap 152 |

Declared skips (`inputs.json`): 7 invocations that only refuse on a scratch home, 2 that dump every tool; capture of
`checkpoints`, `pull-request`, `workspaces` (no palette row on a scratch thread) and `settings:instructions` (no page).

Resume here: the 152 left are web surfaces of plugins with no panel or Settings section, cli features whose operations
are not exposed, and TUI features with no snapshot pair; next is seeded fixtures (`invoke` argv after a seeding step) and
panel params.
