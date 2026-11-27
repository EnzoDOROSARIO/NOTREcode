> Status (2026-11-27): **Landed**. A (doctor), B (operations browser), C/D (deprecations and doctor config diagnostics): nouslkls, xnprqrro, rlttpnqz, nxmztnul.

# cli-ops — `mao doctor` + remote coverage (§10.5), operations browser (§2.9), setting deprecations (§2.10)

Base: `main@origin`. Each executor works in `/Users/astahmer/dev/maocode-threads/agent-<name>` (`node tooling/agent-workspace/main.ts <name>`).
Read `AGENTS.md` + `PRINCIPLES.md` first. Use `node --run <script>`, never `pnpm run`, in loops. Default test timeout is 2 s; a
test that boots a runtime sets a longer one with a `// reason` comment. A timeout under load: rerun the file alone before you debug.

## Findings (measured 2026-11-25 on main@origin)

1. **No doctor anywhere.** `grep -ril doctor apps/*/src packages/*/src plugins/*/src` only finds unrelated strings. Plan 13 L282-286
   lists the wanted checks (`PREFERRED`). The pieces exist as operations: `runtime.info` (pendingRestart, trust),
   `plugins.history` (status active/good/rejected/reverted), `health.list`, `accounts.list` (stored auth, no CLI spawn),
   `trust.status`, `runs.storage`. LKG lives in `<home>/lkg/current` (`apps/cli/src/lkg/store.ts:93-119`, `MAOCODE_LKG_ROOT` overrides).
2. **Remote coverage.** Every *generated* command (from `exposeTools`) already takes `--remote` / `--remote-url`
   (`apps/cli/src/exposed/commands.ts:101-106`). Hand-written commands do not: `commandTable` has 120 entries, 104 call operations;
   only `fleet enroll|workers`, `compute *`, `tests run` reach a server (`--url`, `apps/cli/src/remote.ts`). Measured:
   `node -e "import('./apps/cli/src/command-table.ts').then(m=>console.log(m.commandTable.filter(e=>e.target.kind!=='local').length))"` → 104.
3. **Operations browser.** `operations.explain` (runtime-plugin.ts:65) and `mao ops explain` exist. `mao ops list` reads a
   contracts-only kernel (`apps/cli/src/commands/ops.ts:14-21`), **not** the live registry: no winner, no contribution count, no
   unresolved ops. No web panel, no live-registry operation.
4. **Deprecations.** Zero hits for `deprecat` in `*/src`. Effect 4.1 `toJsonSchemaDocument` drops unknown annotations
   (`~/.references/effect-4.1.0/packages/effect/src/internal/schema/toJsonSchemaDocument.ts:25-50` emits only title/description/
   format/readOnly/writeOnly/default/examples), so the registry (`plugins/config/src/registry.ts:226-294`, built from JSON Schema)
   cannot see a deprecation today. Read it from the AST: `SchemaAST.isObjects(ast)` → `ast.propertySignatures[i].{name,type}` →
   `SchemaAST.resolve(type)` (or `type.context?.annotations` for `annotateKey`).

## Chunks and owners (disjoint files)

| Chunk | Executor | Owns (create/edit) |
| ----- | -------- | ------------------ |
| A doctor + remote ratchet | flash-1 | NEW `packages/runtime/src/doctor-contracts.ts`, `doctor-plugin.ts`, `doctor-builtin.ts`, `packages/runtime/test/doctor.test.ts`; EDIT `packages/runtime/src/builtins.ts` (one line near `backupBuiltin()` L316 + import L27), `packages/runtime/src/index.ts` (append one export line at the end), `packages/runtime/src/exposure.ts` (one line after `'config.resolve',` L14); NEW `apps/cli/test/doctor.test.ts`, `apps/cli/test/remote-coverage.test.ts`; EDIT `apps/cli/src/command-table.ts` (type + a `remote` field on ≤ 25 entries); `plans/13-cli.md` rows L122, L282, L316 |
| B ops browser | flash-2 | EDIT `packages/runtime/src/runtime-plugin.ts`, `packages/runtime/src/index.ts` (line 61 only), `packages/runtime/src/exposure.ts` (one line after `'operations.explain',` L9), `plugins/mcp/src/harness-exposures.ts` (one entry after L278); `plugins/compositions/{package.json,src/plugin.ts,ui/operations.html,test/compositions.test.ts}`; `packages/runtime/test/runtime.test.ts` (one new `it`) |
| C deprecations | flash-3 | EDIT `packages/runtime-contracts/src/settings.ts` (append), `packages/runtime/src/schemas.ts` (re-export), `plugins/config/src/{registry.ts,contracts.ts,service.ts}`, `plugins/config/test/config.test.ts`, `apps/cli/src/commands/config.ts` (diff renderer L143-175) |
| D doctor ← config | lead (or flash-3) after A and C land | `plugins/config/src/plugin.ts` + one test in `plugins/config/test/config.test.ts` |

**Never touch:** `apps/web/src/**` (another session), `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`,
`plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa/**`, `VISION.md` (lead flips ○→● after merge).
Generated files `packages/sdk/src/generated/operations.ts` and the CLI manifest: regenerate in your workspace
(`node --run sdk:gen`), the lead re-runs it after merging A+B (their outputs collide; rerun, do not hand-merge).
`.agents/skills/verify-maocode/references/feature-map.md`: A edits only the `installation` row (L59), B only the `operations`
row (L68) — add the new op id and CLI command to the existing row, no new rows.

---

## Chunk A — `installation.doctor` (flash-1)

Goal: one exposed query that every channel gets from one declaration (golden rule 3): `mao doctor` (generated, so `--remote`
works for free), MCP tool, agent tool, web palette. Other plugins add findings with a `finalize` contribution (golden rule 2).

A1. **Failing test first.** `packages/runtime/test/doctor.test.ts`: copy the boot pattern of `packages/runtime/test/runtime.test.ts:220-240`
(the `operations.explain` test). Invoke `kernel.invokeEncoded('installation.doctor', {})`. Run
`pnpm exec vitest run packages/runtime/test/doctor.test.ts` → must FAIL with `ResolutionError … UnknownOperation`. Keep that output.

A2. `packages/runtime/src/doctor-contracts.ts`:
```ts
export const DoctorStatus = Schema.Literals(['ok', 'warn', 'fail', 'skipped'])
export const DoctorFinding = Schema.Struct({
  check: Schema.NonEmptyString,            // 'home' | 'database' | 'config' | 'plugins' | 'trust' | 'lkg' | 'accounts' | 'health' | 'disk' | plugin ones
  status: DoctorStatus,
  summary: Schema.String,
  hint: Schema.NullOr(Schema.String),      // REQUIRED (non-null) when status is warn|fail: AGENTS.md "Writing plugins" 4
})
export const installationDoctor = defineOperation({
  id: 'installation.doctor', kind: 'query',
  description: 'Checks the health of this installation and says how to fix each problem: home writable, database, config layers, plugins that failed or were reverted, project trust, the last-known-good build, AI accounts, background failures and database size. Plugins add their own findings. Reads only.',
  input: Schema.Struct({ diskWarnMegabytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))) }), // default 1024
  output: Schema.Struct({ worst: Schema.Literals(['ok', 'warn', 'fail']), findings: Schema.Array(DoctorFinding) }),
})
```
Export `DoctorFinding`, `installationDoctor` from `packages/runtime/src/index.ts` (new line at the end).

A3. `packages/runtime/src/doctor-plugin.ts` (pattern: `backup-plugin.ts`). One `impl` named `runtime`. Each check is one small
`Effect` returning a `DoctorFinding`; a check that hits `ResolutionError` (plugin off) returns `skipped` with summary
`<plugin> is off`, never fails the whole call (`Effect.catchTag`). Checks, in order:
1. `home`: `FileSystem` write+remove `<home>/.doctor-probe` → fail hint "Make <home> writable or set MAOCODE_HOME".
2. `database`: `SqlClient` `SELECT 1` → fail hint names the sqlite path from `runtime.info`.
3. `config`: ok, summary lists `runtime.info.pendingRestart` keys; warn when non-empty, hint "Restart `mao serve` so <keys> apply".
   (An invalid config never reaches here: boot fails with `config_invalid`, exit 1 — proved in A6.)
4. `plugins`: `kernel.invoke(pluginsHistory, {})` (`@maocode/plugin-host` contract, runtime already depends on it): fail per
   `rejected`, warn per `reverted`, with the recorded reason; hint "`mao plugins history`, then `mao plugins revert <id>` or fix the plugin".
5. `trust`: `trust.status` when a project exists; untrusted project with `.maocode/` files → warn, hint "`mao trust`".
6. `lkg`: `<home>/lkg/current` exists (respect `MAOCODE_LKG_ROOT` via `Config.option(Config.String(...))`) → ok, else warn,
   hint "`mao lkg` — run `mao lkg --help` for the promote command" (verify the verb name with `node apps/cli/src/main.ts lkg --help`, write it literally).
7. `accounts`: `kernel.invokeEncoded('accounts.list', {})` decoded with a LOCAL minimal schema
   `Schema.Array(Schema.Struct({ account: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }), auth: Schema.NullOr(Schema.Struct({ state: Schema.String, detail: Schema.String })) }))`
   (do NOT add an ai-accounts dependency). Enabled account with `unauthenticated` → warn, hint `mao accounts login <id>`; never spawns a CLI.
8. `health`: `healthList` (`@maocode/observability` contract) failing entries → warn each, hint = the entry's own hint.
9. `disk`: `fs.stat(runtime.info.sqlite).size` > `diskWarnMegabytes` → warn, hint "`mao runs prune` / `mao artifacts prune`".
`worst` = max over findings (`skipped` counts as ok). Add one span per check is NOT needed (no fetch/process); keep `Effect.fn('doctor <check>')`.

A4. `doctor-builtin.ts` (copy `backup-builtin.ts`: id `doctor`, `enabledByDefault: true`, `config: Schema.Struct({})`,
lazy `load`). Register in `builtins.ts` next to `backupBuiltin()`. Exposure in `doctor-plugin.ts` with `exposeTools`:
`{ _tag: 'Tool', operation: 'installation.doctor', cli: { path: ['doctor'] }, render: { _tag: 'Text', lines: [ { each: 'findings', lines: ['{status|pad:8}{check|pad:10}{summary}', '[[          → {hint}]]'] }, 'worst: {worst}' ] } }`.
Check the template filters exist: `grep -n "pad:\|\[\[" plugins/mcp/src/harness-exposures.ts | head`. Add `'installation.doctor',` after `'config.resolve',` in `exposure.ts` (L14).

A5. Make A1 pass and extend it: (a) every finding with status warn|fail has a non-empty hint; (b) `check` set equals the 9 ids;
(c) call `health.report` (observability) with a fake failure first → `health` finding is `warn` with that hint;
(d) a fresh home has `lkg` = warn. `pnpm exec vitest run packages/runtime/test/doctor.test.ts` → pass.

A6. `apps/cli/test/doctor.test.ts` (harness `runCliIn`, `scratch`; remote part copies `apps/cli/test/remote-generated.test.ts`
setup with `startCli` + `server.tokens` + `MAOCODE_SECRET_ME`):
1. `mao doctor --json` → success, JSON has `findings`.  Before A4 it fails as unknown command — show that first.
2. Text output contains `lkg` and `→`.
3. Write `{"server":{"port":"nope"}}` to `<home>/config.json` → `exitCode === 1`, `failure.message` names `config.json`.
4. `mao doctor --remote-url <server url> --json` → the `check` ids equal the local run's, and no `maocode.sqlite` appears in a
   second scratch home used as the client (assert with `fs.exists`).
Run `pnpm exec vitest run apps/cli/test/doctor.test.ts`.

A7. **Remote ratchet** (`apps/cli/src/command-table.ts`): add to `CommandEntry`
`readonly remote?: { readonly via: 'url' } | { readonly localOnly: string }`. Mark `via: 'url'` on `fleet enroll`, `fleet workers`,
`compute providers|provision|list|show|release`, `tests run`. Mark `localOnly` with a reason on: `''` (root turn), `repl`, `chat`,
`mcp serve` ("serves stdio for a local MCP client"), `setup` ("writes this machine's home"), `config edit` ("opens $EDITOR on a local file"),
`page tools`, `page call` ("drives a local browser over CDP"). New test `apps/cli/test/remote-coverage.test.ts`:
1. `const gaps = [...]` = every non-`local` entry with no `remote` field — generate the literal with
   `node -e "import('./apps/cli/src/command-table.ts').then(m=>console.log(JSON.stringify(m.commandTable.filter(e=>e.target.kind!=='local'&&!e.remote).map(e=>e.path))))"`
   and paste it sorted. Assert `assert.deepStrictEqual(computed, gaps)` so a new hand-written command without remote fails, and
   closing a gap forces removing it from the list.
2. For each `via: 'url'` entry, `runCliIn({ args: [...path.split(' '), '--help'] })` output includes `--url`.
Prove it can fail: temporarily delete one `remote` field → test fails; restore.

A8. Docs: `plans/13-cli.md` L282 status `PREFERRED`→`DECIDED (installation.doctor, generated mao doctor)`; L122/L316 row: say
generated commands take `--remote`/`--remote-url`, hand-written gaps are listed in `apps/cli/test/remote-coverage.test.ts`
(copy the list count). Feature map `installation` row: add `installation.doctor` and `mao doctor`.

## Chunk B — live operations browser (flash-2)

B1. **Failing test.** In `packages/runtime/test/runtime.test.ts` add an `it.live` next to L220 calling
`kernel.invokeEncoded('operations.list', {})` → FAIL `UnknownOperation` (record it).

B2. `runtime-plugin.ts`: add
```ts
export const OperationRow = Schema.Struct({ id: Schema.String, kind: Schema.String, description: Schema.String,
  implementedBy: Schema.NullOr(Schema.String), contributions: Schema.Int, direct: Schema.Boolean, unresolved: Schema.NullOr(Schema.String) })
export const operationsList = defineOperation({ id: 'operations.list', kind: 'query',
  description: 'The live operation registry of the current generation: each operation with the contribution that implements it for the caller, how many contributions its plan has, whether it compiles to its implementation directly, and why it cannot resolve. Filter by id prefix or kind. operations.explain shows one plan in detail.',
  input: Schema.Struct({ prefix: Schema.optionalKey(Schema.String), kind: Schema.optionalKey(Schema.Literals(['query', 'mutation', 'stream', 'subscription'])) }),
  output: Schema.Struct({ generation: Schema.Number, operations: Schema.Array(OperationRow) }) })
```
Impl `name: 'runtime'`: `kernel.operations` sorted by id, filtered; per op `kernel.explain(op, yield* CurrentInvocation)` →
`implementedBy: plan.impl.winner`, `contributions: plan.steps.length`, `direct: plan.direct`; on `ResolutionError` →
`implementedBy: null, contributions: 0, direct: false, unresolved: error.message`. `generation` from `(yield* kernel.generation).id`.
Add to the plugin's `operations` array (L90); export `operationsList` in `index.ts` L61; `'operations.list',` after
`'operations.explain',` in `exposure.ts` L9.

B3. Extend B1: the row for `operations.explain` has `implementedBy` starting with `runtime/`, `direct: true`; `prefix: 'threads.'`
returns only `threads.*`; rows sorted. Pass: `pnpm exec vitest run packages/runtime/test/runtime.test.ts -t "operations.list"`.

B4. CLI/TUI: `plugins/mcp/src/harness-exposures.ts` after L278 add
`{ _tag: 'Tool', operation: 'operations.list', render: { _tag: 'Text', lines: ['generation {generation}', { each: 'operations', lines: ['{id}\t{kind}\t{implementedBy|default:-}\t{contributions}[[\t{unresolved}]]'] }] } }`
(no `cli.capabilities`: the live registry must boot every capability). That yields `mao operations list [--prefix] [--kind]`
(generated → `--remote` too) and a TUI/web palette action. Test in `apps/cli/test/` (new file `operations-list.test.ts`):
`mao operations list --prefix threads. --json` decodes and every id starts with `threads.`; text output has `runtime/`.
Point `mao ops list` help at it: in `command-table.ts` do NOT edit (chunk A owns it) — instead mention it in `apps/cli/README.md` L42 table.

B5. Web panel as a plugin `ui/` module (no `apps/web/src` edit). In `plugins/compositions`:
1. `package.json` dependencies add `"@maocode/docklayout": "workspace:*"`, then `pnpm install --offline` in YOUR workspace
   (lockfile changes; tell the lead in your report — trap: lock conflicts with other wave-5 merges are resolved by the lead re-running install).
2. `src/plugin.ts`: copy `plugins/project-checks/src/plugin.ts:91-94` (`uiRoot`) and `:314-327`, with
   `serveUiFolder({ plugin: 'compositions', root })` and `contributeUi({ plugin: 'compositions', entries: [{ _tag: 'PanelKind', plugin: 'compositions', id: 'compositions.operations', title: 'Operations', icon: 'list-tree', multiple: false, source: { _tag: 'Frame', path: 'ui/operations.html' } }] })`
   (check `icon` names accepted: `grep -n "icon" packages/docklayout/src/contracts.ts`). Wrap with `whenLoaded` like task-collab L482.
3. `ui/operations.html`: copy the shell of `plugins/task-collab/ui/tasks.html` (its `invoke` via `parent.postMessage({ type: 'mao.invoke', … })`,
   L62-66). Top: a search `<input>` (filters `operations.list` rows client-side), list of rows (id, kind, implementedBy, contributions,
   red `unresolved`), each row a 44 px `<button>`; tapping calls `operations.explain { operation }` and shows `steps` as an ordered
   list `phase · contribution · placedBy.join(', ')` plus `impl.shadowed`. Every error shows its message + "Retry" button. 390 px:
   single column, no horizontal scroll (`overflow-wrap:anywhere` on ids). Keyboard: Enter on a row opens it, Escape closes.
4. Test in `plugins/compositions/test/compositions.test.ts`: boot as task-collab test L222-225 does and assert
   `ui.contributions` includes `{ _tag: 'PanelKind', id: 'compositions.operations' }`; and `kernel.invokeEncoded('ui.module', { plugin: 'compositions', path: 'ui/operations.html' })`
   returns a `source` containing `operations.list` (see `plugins/project-checks/test/project-checks.test.ts:255-270`). Fails before step 2.
5. Feature map `operations` row: add `operations.list`, `mao operations list`.

## Chunk C — setting deprecations (flash-3)

C1. `packages/runtime-contracts/src/settings.ts` append:
```ts
const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
export const SettingDeprecation = Schema.Struct({ since: IsoDate, removeAfter: Schema.optionalKey(IsoDate), replacement: Schema.optionalKey(Schema.String), reason: Schema.String })
export type SettingDeprecation = typeof SettingDeprecation.Type
export const settingDeprecationKey = 'maocode/deprecated'
/** `Schema.Int.annotate(deprecatedSetting({ since: '2026-11-01', removeAfter: '2027-03-01', replacement: 'runs.leaseMillis', reason: '…' }))` */
export const deprecatedSetting = (deprecation: SettingDeprecation) => ({ [settingDeprecationKey]: deprecation })
```
Re-export the three from `packages/runtime/src/schemas.ts` (where `SettingApply` is re-exported).

C2. **Failing test** in `plugins/config/test/config.test.ts` `describe('settings registry')`: a fixture built-in
`builtin({ id: 'fixture-old', description: 'x', enabledByDefault: false, config: Schema.Struct({ oldKnob: Schema.optionalKey(Schema.Int.annotate(deprecatedSetting({ since: '2020-01-01', removeAfter: '2021-01-01', replacement: 'fixture-old.newKnob', reason: 'renamed' }))), soonKnob: Schema.optionalKey(Schema.Int.annotate(deprecatedSetting({ since: '2026-01-01', removeAfter: '2999-01-01', reason: 'going away' }))), newKnob: Schema.optionalKey(Schema.Int) }), plugins: () => [] })`,
`SettingsCatalog.make({ builtins: [...builtins, fixture] })` → assert `byKey.get('fixture-old.oldKnob')?.info.deprecated` deep-equals
the annotation, `newKnob` has none. Fails before C3 (`deprecated` undefined). Core settings get the field too (C3) but no core
setting is deprecated today, so only the built-in path is tested.

C3. `plugins/config/src/contracts.ts`: `SettingInfo` add `deprecated: Schema.optionalKey(SettingDeprecation)`; same field on
`EffectiveSetting` and `DiffEntry`; `configDiff` output add `stale: Schema.optionalKey(Schema.Array(Schema.Struct({ key: Schema.String, plugin: Schema.String, deprecated: SettingDeprecation, removalPassed: Schema.Boolean })))`.
(`optionalKey` everywhere: no existing client or fixture breaks.)
`registry.ts`: `CoreSetting` gets `readonly deprecated?: SettingDeprecation` copied in `coreDefinition`; `builtinDefinitions`
reads per field: `const deprecations = deprecationsOf(entry.configSchema)` where `deprecationsOf` walks `SchemaAST.isObjects(schema.ast)`
`propertySignatures`, takes `SchemaAST.resolve(ps.type)?.[settingDeprecationKey] ?? ps.type.context?.annotations?.[settingDeprecationKey]`,
decodes it with `Schema.decodeUnknownOption(SettingDeprecation)` (bad annotation → ignored), returns `Map<string, SettingDeprecation>`.
Non-Objects AST → empty map (document in a one-line comment why).
`service.ts`: `resolveSetting` copies `deprecated`; `diff` (L328-350) copies it into each entry and fills `stale` with modified
settings that carry one; `removalPassed` = `removeAfter` < today (`Clock.currentTimeMillis`, compare ISO date strings `new Date(ms).toISOString().slice(0,10)`).

C4. Extend `describe('diff and search')` (L216): fixture installation sets `oldKnob` and `soonKnob` (service built with the
fixture registry: `setup` takes `registry` as a module const L20 — add an optional `registry` field to `Fixture` and use
`fixture.registry ?? registry`). Assert `stale` = `[{key:'fixture-old.oldKnob', removalPassed:true,…},{key:'fixture-old.soonKnob', removalPassed:false,…}]`.
`pnpm exec vitest run plugins/config/test/config.test.ts` → pass.

C5. CLI `apps/cli/src/commands/config.ts` diff renderer (L160-170): after a setting line with `deprecated`, print
`    deprecated since {since}[; removed after {removeAfter}][; use {replacement}] — {reason}`, and when `removalPassed`,
`    past its removal date: move it now (mao config unset <key>)`. Test: in `apps/cli/test/config.test.ts`? The CLI cannot load a
fixture built-in, so prove the renderer with a pure test: extract the line builder as `deprecationLine(setting, stale)` in
`config.ts` and add `apps/cli/test/config-deprecation.test.ts` calling it (fails before C5: import missing).
`mao config schema --json` carries `deprecated` automatically via `SettingInfo` — no code.

## Chunk D — doctor reports stale settings (after A and C are merged; lead or flash-3)

D1. `plugins/config/src/plugin.ts`: `contribute(installationDoctor).finalize({ name: 'config-deprecations', map: output => … })`
calling the service's `diff({})`; append one finding per `stale` row: `check: 'config:<key>'`, status `fail` if `removalPassed` else
`warn`, hint `Replace <key> with <replacement> (mao config unset <key>; mao config set <replacement> …)` or `mao config unset <key>`.
Recompute `worst`. Wrap in `whenLoaded` (doctor built-in may be off).
D2. Test in `plugins/config/test/config.test.ts` `describe('config plugin in a runtime')` (L398 pattern) with an installation that
sets a deprecated core/fixture key → `installation.doctor` output has the `config:` finding. Fails before D1.

## Done criteria (each executor in its workspace, then the lead once after merge)

1. Focused: `pnpm exec vitest run <your test files>` → all pass; show the recorded "before" failure for each new test.
2. `node --run sdk:gen`, then `jj diff --stat` shows `packages/sdk/src/generated/operations.ts` changed (A/B only).
3. `node --run typecheck` → 0 errors. `node --run lint` → passes (ratchet: never raise a cap; knip: no new unused exports —
   e.g. do not export `DoctorStatus`/`OperationRow` unless imported). `node --run fmt` then `node --run fmt:check` clean.
4. `node --run audit -- packages/runtime` (A, B) / `-- plugins/config` (C): no new unclassified operation.
5. `node verification/src/scratch/main.ts map --check` → passes (feature-map rows updated).
6. Lead after merge: `node --run test` once; `MAOCODE_SCREENSHOTS=1` evidence via the `verify-maocode` skill: `mao doctor`
   recording, `mao operations list --prefix threads.`, the Operations panel at desktop and 390 px. Unproven → `plans/17-verification-debt.md`.

## Traps

1. `capabilities` on a CLI exposure narrows what the one-shot runtime boots (`apps/cli/src/runtime.ts:205-222`); `ai-accounts` is
   opt-in, so `accounts` will be `skipped` in a default CLI run — expected, assert `skipped` not `ok` in A6.
2. Generated commands read a cached manifest; after adding an exposure run `node apps/cli/src/main.ts ops exposed --refresh` if
   `mao doctor` is "unknown command" in a manual run (tests compute it fresh).
3. Unknown annotation keys never reach JSON Schema (finding 4) — do not try `jsonSchema['deprecated']`.
4. Effect 4.1 only (`~/.references/effect-4.1.0`); no `node:*` imports; no `as` casts; arrow functions; kebab-case files.
5. Runtime-booting tests: set timeout per test with a reason (`// boots a local runtime`), e.g. 15_000.
6. `pnpm exec vitest related <files> --run` picks dependent tests (generated.test, render-parity, codegen) — run it before reporting.
