> Status (2026-11-27): **Partly landed**. Feature-list format, initial plugin rows and the live scene pilot: vspoxsyr, rtqsoznz, mvsuotrm; rollout incomplete.

# features — one feature list per plugin, each feature linked to its proof (PLAN ONLY, build later)

Planner: p-features, 2026-11-26. Base `main@origin` = `9ff01da4`. User (2026-11-26): keep dshfiles' per-plugin feature
list → tests, mandatory screenshots and `dshx dev open/shot`; no test friction while the UI churns; plan a ratchet.
**Nothing below is built now.** Each chunk starts only when the lead green-lights it.

## 1. What exists (measured, read-only)

### dshfiles (the model)

1. `plugins/@dshfiles/<p>/dshx.features.json`, `{schemaVersion:1, features:[…]}`. **571 features** in all catalogs
   (node count over every file). Keys on all 571: `id title summary surfaces surface destination currentSurface
   configuration states failureModes externalDependencies verification telemetry`; `reach` 367, `onboarding` 99,
   `reachNarrow` 83. Example: `plugins/@dshfiles/backlog/dshx.features.json` feature `capture-and-triage`.
2. `verification[]` kinds (`tooling/dshx/packages/dshx/src/project/features.ts:97-105`): `gherkin {id, featureFile}`,
   `unit-test`/`host-test {id, file, testName}`, `not-applicable`. The Gherkin link is a tag `@scenario:<id>` above a
   `Scenario:` in `tooling/dshx/e2e/features/*.feature` (115 files).
3. `tooling/dshx/scripts/feature-coverage.mjs --check|--report` (`features:check`): schema, globally unique ids,
   gherkin tag exists, `testName` string found in `file`, bundle feature needs gherkin, telemetry declared, onboarding
   block + pack membership. Shrink-only baseline `tooling/dshx/feature-presentation-baseline.json` (now `[]`).
4. Screenshots (`dshfiles/AGENTS.md:347-354`, `docs/plugin-screenshots.md`): a catalog with a `client` surface ⇒ ≥1
   `docs/screenshots/<feature-id>.png` embedded in the README; `node --run check:screenshots`
   (`scripts/plugin-screenshots.mjs --check`, part of `check:green`) fails without it, >1 MB fails; `pnpm screenshots`
   walks each feature's `reach` with `dshx dev open` then `dshx dev shot`.
5. `dshx dev up|doctor|open|shot|keep|down` (`tooling/dshx/packages/dshx/src/cli/scratch.ts:100-170`): `open <feature>`
   runs the feature's `reach` steps (`click/fill/press/hover/expect/seed/attach`, `--narrow` = 390×844 + `reachNarrow`),
   `shot` saves png + console/network error summary. Gallery: `onboarding/scripts/generate-catalog.ts` →
   `onboarding/src/generated/feature-catalog.ts` feeds the searchable feature gallery, `dshx setup` review titles
   (`setup/setup-plan.ts:139-146`) and `scripts/pack-docs.ts`.

### maocode (what to fold)

1. `docs/catalog/<id>.md` (58 files): front matter `readme`, `screenshots`, `recordings` + `## Use cases` (146 numbered
   items total) + `## Key settings`; `docs/src/catalog.ts` `parseEntry`/`validate` (`node --run docs:check`).
2. `.agents/skills/verify-maocode/references/feature-map.md`: one row per **operation namespace**, every registered op
   once; `verification/src/scratch/feature-map.ts` (`map --check`, boots `mao` for the registry). Evidence column =
   paths/prefixes, often just `plugins/<p>/test/`.
3. `verification/src/scratch/main.ts`: `smoke | up | doctor | mao | shot --name --at --expect --phone-tap --viewport
   | down | map --check`; `drive.ts:63` viewports desktop 1280×800, phone 390×844.
4. `apps/cli/artifacts/*.txt` (155 recordings, `apps/cli/test/harness.ts:132`, `apps/cli/test/artifacts.test.ts`
   diffs line-for-line); `apps/web/artifacts/*.png` (80 desktop, 75 phone) from `*.system.test.ts` with
   `MAOCODE_SCREENSHOTS=1`. VISION.md: numbered lines per section, names no files (keep it so). Golden rule 9.
5. **No Foldkit Scene test exists** (`grep foldkit/test` in apps/plugins/packages: 0 files).

### Foldkit Scene (installed `foldkit@0.171.0`, `apps/web/node_modules/foldkit/dist/test/scene.d.ts`)

1. `Scene.scene({update, view}, given(model), click|type|submit|keydown|expect(locator).toExist/toHaveText/…,
   Command.expectExact/resolve/resolveAll, Mount.*, Subscription.*, expectHandled/Ignored, expectOutMessage)`. Locators:
   `role(name)`, `label`, `text`, `testId`… over the **VNode tree**: no DOM, runs in plain Node. Only `pointerDown/Up`
   touch `document` (`scene.js:1062`). Every Command must be resolved; views with inputs go through
   `Scene.withViewInputs`. Model-level assertions: `Story`.
2. Trial (scratchpad script, nothing in repo): backlog `body` from `apps/web/src/web/views/backlog-body.ts`, given
   `available:'off'` → click button "Turn on" → `Command.expectExact(EnableBacklog)` → resolve with `Message.Loaded` →
   "Turn on" absent. **101/101 passed, 1.8 ms/scene, cold import 2–4 s** (machine loaded). A Command is matched by a
   same-name Definition: `Command.define('EnableBacklog', {messages:[Message.Loaded, Message.Off, Message.Failed],
   execute: Effect.die('scene')})`, so no production export is needed.
3. Scene cannot prove: CSS/layout (YumCSS sheet, 390 px overflow, 44 px targets), real focus/keyboard order, drag and
   drop, the kernel round trip (the test supplies Command results), subscriptions' real streams, pixels. Those stay in
   one `*.system.test.ts` journey per plugin + the screenshot pair.

## 2. Design

1. **One file per plugin: `<package dir>/features.json`** — the package dir is `dirname(readme)` of
   `docs/catalog/<id>.md` (e.g. `plugins/backlog/features.json`, `apps/web/features.json`). No new front matter key.
2. Schema (`verification/src/features/schema.ts`, Effect Schema, decoded once):
   ```ts
   Proof = Union(
     { kind: 'scene',  file, test },            // apps/web/test/<plugin>.scene.test.ts, headless, ms
     { kind: 'unit',   file, test },            // vitest in-process
     { kind: 'system', file, test },            // real processes / browser journey
     { kind: 'cli',    recording },             // apps/cli/artifacts/<x>.txt
     { kind: 'screenshot', desktop, phone },    // both paths required: the pair IS the rule
     { kind: 'periodic', check },               // verification check id (verify:periodic)
     { kind: 'debt', id })                      // plans/17-verification-debt.md row id
   Feature = { id /^[a-z0-9][a-z0-9-]*$/, title, summary,              // user terms, like VISION
               surfaces: Array<'web'|'cli'|'agent'|'mcp'|'tui'|'server'>,
               operations: Array<string>, settings?: Array<string>, vision?: Array</^\d+\.\d+$/>,
               reach?: { at: string, expect?: string, phoneTap?: string }, proof: Array<Proof> }
   File = { plugin: string, features: NonEmptyArray<Feature> }   // global id = `<plugin>/<feature id>`
   ```
3. Feature **complete** = ≥1 of scene|unit|system; `web` ∈ surfaces ⇒ a screenshot pair **and** scene|system;
   `cli` ⇒ a cli recording. Otherwise finding `missing` (advisory). `debt` proof turns `missing` into `debt` (reported,
   not counted), matching golden rule 9's "unproven claims go to plans/17".
4. Finding `broken` (always exit 1, only for files that exist): bad schema, duplicate id, file path missing, `test`
   string not found in `file` (dshfiles' cheap grep), recording/screenshot missing, operation not in any feature-map row
   (parse with `FeatureMap.parse`, no `mao` boot), setting key unknown (later, via `docs/reference/catalog.json`),
   vision line not in VISION.md.
5. Advisory finding `uncovered`: an op of the plugin's feature-map row named by no feature.
6. **Ratchet** `verification/features/caps.json` `{ "<plugin>": <max missing> }`, like `tooling/lint-ratchet/caps.json`:
   absent plugin = advisory; listed plugin fails above its cap; `--write` only lowers. Mandatory = a cap of 0.
7. **Derivations (no second catalog):**
   1. Catalog page: once `features.json` exists, `docs/src/catalog.ts` renders `## Features` from it and unions
      screenshots/recordings from proofs; the `.md` keeps the paragraph + `## Key settings` and must drop
      `## Use cases`/`screenshots:`/`recordings:` (validate: one or the other, never both).
   2. Feature map keeps Operations/CLI (op → reach index, registry-complete); its Evidence cell may read
      `features.json` and `map --check` resolves it to the proofs.
   3. VISION: `features report --vision` lists per line the features and their status; flags a `✓` line whose features
      are `missing`. VISION.md itself is not edited.
   4. Screenshots: `shot --feature <plugin>/<id> [--update]` walks `reach` (desktop + phone) on the scratch instance,
      writes `<evidence>/<plugin>-<id>-{desktop,phone}.png`, `--update` copies onto the proof's paths = `dshx dev
      open + shot`.
   5. Gallery (later): the docs site `/catalog/` index shows every feature with its desktop/phone pair.

## 3. Chunks (each one revision; start only on the lead's go)

| Chunk | Executor | Files (exclusive) | Blocked by |
| --- | --- | --- | --- |
| A checker | flash-1 | `verification/src/features/{schema,check,main}.ts` (new), `verification/test/features.test.ts` (new), root `package.json` script `features:check` | nothing |
| B Scene pilot | flash-2 (parallel with A) | `apps/web/test/backlog.scene.test.ts` (new) | nothing |
| C backlog catalog | flash-1 after A+B | `plugins/backlog/features.json` (new), `verification/features/caps.json` (new) | A, B |
| D shot --feature | flash-2 after A | `verification/src/scratch/{main,drive}.ts`, `verification/test/scratch-*.test.ts` | A |
| E derive catalog | later | `docs/src/catalog.ts`, `docs/catalog/backlog.md` | C + task "small" landed `docs/src` |
| F feature-map + VISION report | later | `verification/src/scratch/feature-map.ts`, feature-map.md backlog row, `check.ts` | C |

### A — checker (advisory)

1. `schema.ts`: §2.2 verbatim with `Schema.Struct`/`Schema.Union`/`Schema.Literals`, `onExcessProperty: 'error'`.
2. `check.ts`: `Effect.fn('features check')`, input `{ repoRoot }`; find catalogs = for each `docs/catalog/*.md`
   (skip README) read `readme:` → `dirname/features.json` if it exists; decode; produce `Finding {plugin, feature,
   kind: 'broken'|'missing'|'debt'|'uncovered', message, fix}` per §2.3–2.5; caps per §2.6. Use `FileSystem`/`Path`
   (no `node:*`), `FeatureMap.parse` from `../scratch/feature-map.ts` (export it if not exported — it is, via class).
3. `main.ts`: `check [--plugin p] [--json] [--write]`, `report [--vision]`; exit 1 only on `broken` or cap overflow.
4. Root `package.json` scripts: `"features:check": "node verification/src/features/main.ts check"`.
5. Tests `verification/test/features.test.ts` (fixture dirs under a temp dir via `FileSystem.makeTempDirectoryScoped`):
   1. valid file, all proofs present → 0 findings; 2. `test` name absent from file → `broken`; 3. web feature without
   phone screenshot → `missing`; 4. `debt` proof → `debt`, not counted; 5. capped plugin over cap → exit-worthy;
   6. duplicate id → `broken`; 7. unknown op → `broken`. Before: `pnpm exec vitest run verification/test/features.test.ts`
   → module not found; after → 7 passed.
6. Check: `node --run features:check` on main → `0 catalogs` (no features.json yet), exit 0.

### B — Scene pilot (`apps/web/test/backlog.scene.test.ts`)

1. Imports: `import { Scene } from 'foldkit/test'`, `Command` from `foldkit`, `Effect` from `effect`,
   `body` from `../src/web/views/backlog-body.ts`, `Message, type Model` from `../src/web/views/backlog.ts`, `Column`/
   `Item` types from `@maocode/backlog/contracts` (build real values, no casts).
2. Helper `named(name)` = `Command.define(name, { messages: [Message.Loaded, Message.Off, Message.Failed], execute:
   Effect.die('scene') })` (trial-proven: matching is by name). Base model = the 12 fields of `Model` with `open: true`.
3. Scenes (each `it(...)` calls `Scene.scene({ update: body.update, view: body.view }, …)`):
   1. `'turning the plugin on from the board shows the columns'` — the trial in §1 Foldkit 2.
   2. `'adding an item sends one create with the trimmed title'` — given `available:'on'`, one column; `type` into the
      add field (read its label in `backlog-body.ts` board(); use `Scene.label(...)`), `submit`/click "Add" →
      `Command.expectExact(named('CreateItem'))` → resolve `Message.Loaded` with the new item → its title visible.
   3. `'a blank draft sends nothing'` — click Add with `draft: '  '` → `Scene.Command.expectNone()` (scene.d.ts:189).
   4. `'moving a card to done while its review waits asks first'` — follow `moveOrConfirm` (backlog-body.ts:85-90);
      assert the confirm text, click accept → `named('MoveItem')`.
4. Before: the file does not exist. Make one assertion fail on purpose once (wrong text) to show it can fail; restore.
5. Check: `pnpm exec vitest run apps/web/test/backlog.scene.test.ts` → 4 passed. Cold import ~2–4 s happens at
   collection, not inside the 2 s test timeout; if a test times out under load, rerun the file alone.

### C — backlog features.json (pilot, then cap 0)

1. Seed from `docs/catalog/backlog.md` Use cases (3) + the board UI: ids `board`, `agent-pickup`, `review-gate`,
   `tracker-sync`, `thread-references`. Map existing proof only (do not invent):
   1. `board` (web, cli): scene tests B.1–B.3; system `apps/web/test/backlog.system.test.ts` test name starting
      `'the Board shows once Settings turns the plugin on'` (copy the exact string, line 20); screenshot pair
      `apps/web/artifacts/backlog-desktop-01-board.png` + `backlog-phone-01-board.png`; cli
      `apps/cli/artifacts/backlog-list.txt`; reach `{ at: '/', expect: 'Board' }`.
   2. `agent-pickup` (agent, server): unit `plugins/backlog/test/backlog.test.ts`
      `'two agents never hold the same item; only the holder or a person releases; a claimed item cannot be started by another agent'`
      and `'start → review → accept → done, with links, a receipt and the claim released'`.
   3. `review-gate` (web, server): unit `'a rejected review puts the item back in todo, flagged and unclaimed'`, scene
      B.4, pair `backlog-{desktop,phone}-04-confirm.png`, cli `backlog-move.txt`; settings `backlog.reviewMode`.
   4. `tracker-sync` (cli): system `plugins/backlog/test/github-sync.system.test.ts` (copy its `it` name),
      `linear-sync.test.ts`, cli `backlog-sync.txt`.
   5. `thread-references` (agent): unit `'b:<id> in a thread message links the thread and moves a todo item to doing'`.
   6. `operations`: split the feature-map `backlog` row's 16 ops across the five; vision lines: grep VISION.md for
      "board"/"backlog" and cite numbers only if the line is clearly the same feature.
2. `node --run features:check -- --plugin backlog` → 0 broken; fix `missing` or add `debt`. Then
   `caps.json` `{ "backlog": 0 }` and rerun → exit 0. Break one test name → exit 1 (the "before"), restore.

### D — `shot --feature`

1. `main.ts` usage + parse `--feature <plugin>/<id>` and `--update`; load the feature via chunk A's decoder; map
   `reach.at/expect/phoneTap` to the existing `shoot` options (`drive.ts:74`), name `<plugin>-<id>`.
2. `--update`: copy `<evidence>/<plugin>-<id>-{desktop,phone}.png` onto the feature's screenshot proof paths.
3. Test: extend the existing scratch arg-parse test (find it with `grep -l "phone-tap" verification/test`) — `--feature
   x` without `/` → UsageError with a hint. Proof on the app: `up` → `shot --feature backlog/board` → two pngs → `down`.

## 4. What becomes mandatory when

1. Now (UI churn): nothing new is mandatory. `features:check` fails only on `broken` refs inside existing files.
2. After C: `backlog` capped at 0 (pilot). No screenshot refresh duty beyond existence (no pixel diff).
3. When the user says the UI is stable: add `node --run features:check` to `pnpm run lint`; a new built-in must ship
   `features.json` at cap 0; `docs:check` requires it for new catalog ids.
4. Rollout: one plugin per revision, cap set to its current `missing` count, then lowered. Optional helper later:
   `features init <plugin>` seeds the file from Use cases + catalog front matter + feature-map evidence.

Cost: A ≈ 300 LOC + 7 tests (1 executor-hour); B ≈ 80 lines (30 min); C 30–45 min; D 1 h; per later plugin
20–45 min (~58 pages, ~146 use cases ⇒ ~150–200 features). `features:check` reads files only (no `mao` boot).

## 5. Do NOT touch

Other session: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`.
Other wave-5 tasks: `docs/src/*`, `docs/reference/*` (task small), `apps/web/test/*.system.test.ts` incl.
`backlog.system.test.ts` (browser.patch), `docs/catalog/{models,integration-queue,share-links,threads}.md`, feature-map
rows other than `backlog` (cli-ops, intqueue), `verification/src/checks/*`, `verification/README.md` (mem-compare).
Never edit `apps/web/src/web/views/backlog*.ts` for the Scene test (no exports needed).

## 6. Done criteria (per chunk)

1. A: `pnpm exec vitest run verification/test/features.test.ts` → 7 passed; `node --run features:check` → exit 0.
2. B: `pnpm exec vitest run apps/web/test/backlog.scene.test.ts` → 4 passed.
3. C: `node --run features:check -- --plugin backlog` → `backlog: 5 features, 0 missing, 0 broken`, exit 0.
4. D: `node verification/src/scratch/main.ts shot --dir $D --feature backlog/board` → two png paths.
5. All: `node --run typecheck`, `node --run lint`, `node --run fmt:check` once at the end.

## 7. Traps

1. `node --run x -- args` (a bare arg after the script name is dropped); never `pnpm run` in loops.
2. 2 s default timeout; Scene import is slow cold — rerun the file alone before blaming code.
3. `foldkit/test` exports namespaces: `import { Scene } from 'foldkit/test'`, not `Scene.given` from the module root.
4. Every Command a scene produces must be resolved or the scene throws "Commands without resolvers: <name>" — that
   message names the Definition to add.
5. `test` proof strings are matched verbatim in the file: copy them, including quotes/arrows (`→`).
6. No `node:*` imports in `verification/src/features` (oxlint + `no-node-imports.test.ts`).

## 8. Open decisions (for the user)

1. Location `<package>/features.json` (recommended, next to code) vs `docs/catalog/<id>.json`.
2. JSON (recommended: tooling reads it without importing plugin code, no knip entry) vs typed `features.ts`.
3. Replace `## Use cases` with the generated `## Features` (recommended) or keep both texts.
4. `reach` grammar: keep `at/expect/phoneTap` (recommended now) or port dshx steps (`click/fill/press/seed`) later.
5. When to wire `features:check` into `pnpm run lint` (proposed: when the UI is declared stable).
6. Cap unit: per-plugin `missing` count (recommended) vs a yes/no "gated" list.
