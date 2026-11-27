> Status (2026-11-27): **Landed with scope limits**. A (admin secrets inventory) and B (leftovers list and remove): osntutrl, yvlousur, omsskmuw; secret values stay hidden.

# secrets-leftovers: `secrets.list` (VISION §13.12) and `leftovers.list/remove` (§14.8)

Base: `main@origin` fd6a2e22. Two independent chunks with disjoint files. **Chunk A (secrets) → executor 1, chunk B
(leftovers) → executor 2.** Both are new behavior: write the failing test first, run it, keep the failure line for
the report, then implement.

## Goal and evidence

1. VISION.md:288 `○ A view to browse and manage secret references, values never shown.` Today only `secrets.resolve`
   exists (`packages/runtime-contracts/src/secrets.ts`, `layerEnvSecrets`). `grep -rln "secrets\.list" packages plugins apps`
   finds 0 files. Aliases appear in config documents (installation `config.json`, project, home profiles), in AI
   accounts (`plugins/ai-accounts`, column `secret`), and as the `secrets` alias→variable mapping (`config.ts:243`).
2. VISION.md:299 `○ … Leftover processes, workspaces and jobs are listed and can be removed.` `grep leftovers` finds no
   operation. The pieces already exist: processes `status: 'orphaned'` (`plugins/processes/src/supervisor/daemon.ts:101`
   `reconcile`), `workspaces.list/remove` (`plugins/workspace-jj/src/contracts.ts:266,424`), `threads.get` with
   `archivedAt` (`plugins/threads/src/contracts.ts:37`), `runs.list/cancel` with parked states `waitingApproval | waiting
   | paused` (`plugins/runs/src/run-schemas.ts:8`), `artifacts.list/remove` with `expiresAt`
   (`plugins/artifacts/src/contracts.ts:37`), and the held-change revset of `tooling/agent-workspace/agent-workspace.ts:145`.
3. Supervisor leak: `e50f720ab023 fix(processes): stop the supervisor when its home or lock is gone` (39 daemons at
   ppid 1 measured). A leaked supervisor of a *deleted* home now exits by itself and is not ours: leftovers never lists
   or signals processes this installation's supervisor did not start. Only records the supervisor holds are candidates,
   and removal goes through `processes.stop`, never a raw pid.

## Shared rules (both chunks)

1. Seams: `defineOperation` + `contribute`. Exposure for every channel: `exposeTools` entry (agent tool, MCP, `mao`
   command, palette) + `packages/runtime/src/exposure.ts`. Internal seams get `{ _tag: 'Internal', operation, reason }`
   in the same `exposeTools` call (the audit counts unclassified ops). Copy the shape of
   `packages/runtime/src/doctor-plugin.ts:49-62` and its `control.active).builtin.includes('mcp')` guard (L243).
2. UI: a plugin `ui/*.js` Module in the `settings.sections` slot (rendered by `main.ts:1110` without edits). Template:
   `plugins/project-checks/ui/results-card.js` (api.Command, api.hosted, h.Style with `--mao-color-*`, 44 px rows).
   Test template: `plugins/project-checks/test/project-checks.test.ts:258-283` (`PluginUi.registerContributions`,
   `registry.load(slotItemKey({ slot: 'settings.sections', id }))`, `body.init({})`, run `command.effect`).
3. Do NOT touch: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
   `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`,
   `VISION.md`, `plans/14-gap-audit.md`, `plans/17-verification-debt.md` (other tasks; the lead flips VISION lines).
4. Shared files, edited at **different anchors only** (the lead merges both):
   1. `packages/runtime/src/builtins.ts`: A imports after L33 (`doctorBuiltin` import) and lists `secretsBuiltin()` after
      L415 `doctorBuiltin(),`; B imports after L50 (`agentPresetsBuiltin` import) and appends `leftoversBuiltin(),` after
      L447 `agentPresetsBuiltin(builtin),`.
   2. `packages/runtime/test/builtins.test.ts:31-57`: A inserts `'secrets',` after `'doctor',`; B appends `'leftovers',`
      after `'agent-presets',`.
   3. `packages/runtime/src/exposure.ts`: A adds `'secrets.list',` after L15 `'config.resolve',`; B adds `'leftovers.list',`
      after L58 `'runs.storage',` and `'leftovers.remove',` (admin: it stops processes, deletes folders) after
      `'orgs.remove',` in `adminOperations`.
   4. Generated: `packages/sdk/src/generated/operations.ts` (`node --run sdk:gen`), `docs/reference/*`
      (`node --run docs:build`). Each executor regenerates in its own workspace; the lead regenerates once after merging.
5. Traps: use `node --run <script>` (with `--` before args), not `pnpm run`. Default test timeout 2 s: a test that boots
   the runtime (`local()`) or a supervisor sets 15 000 with a reason comment, like `doctor.test.ts:46`. A timeout under
   machine load: rerun the file alone before debugging. No `node:*` imports. No `as` casts. No fixed sleeps: `TestClock`
   for ages. Never print a secret value, even in a failing assertion message.

## Chunk A — secrets (executor 1)

Files owned: `packages/runtime-contracts/src/secrets.ts`, `packages/runtime/src/secrets-catalog.ts` (new),
`packages/runtime/src/secrets-builtin.ts` (new), `packages/runtime/ui/secrets.js` (new),
`packages/runtime/test/secrets-catalog.test.ts` (new), `knip.jsonc`, plus the shared anchors above.

1. Contracts in `packages/runtime-contracts/src/secrets.ts` (it already depends on `@maocode/kernel`):
   1. `export` the existing `secretVariable` (rename nothing).
   2. `SecretUse = Struct({ alias: String, source: String, where: String })` — `source`: `installation`, `project`,
      `profile:<name>`, `accounts`; `where`: dotted path (`plugins.builtin.inbox.config.webPush.vapidKey`,
      `server.tokens[0].token`) or `accounts.<id>`.
   3. `secretsReferences` = `defineOperation({ id: 'secrets.references', kind: 'query', input: Struct({}), output:
      Array(SecretUse) })`, description: internal seam; plugins that store references outside config append theirs
      with a `finalize` contribution.
   4. `SecretEntry = Struct({ alias, variable: String, state: Literals(['set','missing']), uses: Array(Struct({ source,
      where })) })` and `secretsList` (`secrets.list`, query, input `{}`, output `Struct({ secrets: Array(SecretEntry) })`),
      description: "Every secret:ALIAS the configuration and plugins reference, where, and whether its variable is set on
      the server. Never returns a value, its length or a hash. Read-only." No other field ever.
2. Failing test first: `packages/runtime/test/secrets-catalog.test.ts`, harness of `doctor.test.ts:1-15`. Write
   `dirs.installationFile` = `{ secrets: { UNUSED: 'NOPE_VAR' }, plugins: { builtin: { inbox: { config: { webPush: {
   vapidKey: 'secret:VAPID', subject: 'mailto:n@maocode.test' } } } } } }` (boots: `builtins.test.ts:133-155`), session env
   `{ MAOCODE_HOME, MAOCODE_SECRET_VAPID: value }` with `value = 'tok-3f9a-very-secret'`. Assert, via
   `kernel.invokeEncoded('secrets.list', {})`:
   1. `deepStrictEqual` to `{ secrets: [ { alias: 'UNUSED', variable: 'NOPE_VAR', state: 'missing', uses: [] }, { alias:
      'VAPID', variable: 'MAOCODE_SECRET_VAPID', state: 'set', uses: [{ source: 'installation', where:
      'plugins.builtin.inbox.config.webPush.vapidKey' }] } ] }` (sorted by alias).
   2. `assert.notInclude(JSON.stringify(output), value)` and `notInclude(…, String(value.length))`.
   3. `tools.list` (or `toolsExposed`) contains `secrets.list` with `cli.path ['secrets']`.
   Before: `pnpm exec vitest run packages/runtime/test/secrets-catalog.test.ts` → fails (`UnknownOperation secrets.list`).
3. `packages/runtime/src/secrets-catalog.ts` → `secretsCatalogPlugin = definePlugin({ id: 'secrets', operations:
   [secretsReferences, secretsList], setup })`; setup reads `ConfigStore`, `LiveConfig`, `RuntimeConfig`, `Secrets`,
   `PluginControl`, `Path` (all in `RuntimeServices`, `builtins.ts:53-66`). Contributions:
   1. `contribute(secretsReferences).impl({ name: 'config' })`: read `{scope:'installation'}`, `{scope:'project', project}`
      when `config.project !== null`, and every `listProfiles({ project: null })` name as `{scope:'profile', name,
      project: null}`; walk each JSON object recursively; every string matching `/^secret:([A-Za-z0-9_]+)$/` yields a use
      with its path (`a.b[2].c`). Store errors → skip that document (`Effect.orElseSucceed`), never fail the list.
   2. `contribute(secretsReferences).finalize({ name: 'accounts' })`: `kernel.invokeEncoded('accounts.list', {})`, decode
      `Array(Struct({ account: Struct({ id: String, secret: NullOr(String) }) }))` (same trick as
      `doctor-plugin.ts:178-186`); any failure (ai-accounts off) → append nothing.
   3. `contribute(secretsList).impl({ name: 'env' })`: `mapping = (yield* live.current).secrets`; aliases = uses ∪
      `Object.keys(mapping)`, sorted, deduplicated; per alias `variable = secretVariable('secret:'+alias, mapping)`,
      `state = yield* secrets.resolve(ref).pipe(Effect.as('set'), Effect.orElseSucceed(() => 'missing'))`. The resolved
      Redacted is discarded inside `Effect.as`: never bind it to a variable.
   4. `exposeTools({ name: 'secrets', entries: [ { _tag: 'Tool', operation: 'secrets.list', title: 'Secret references',
      cli: { path: ['secrets'] }, render: { _tag: 'Text', lines: [{ each: 'secrets', lines: ['{alias|pad:24}{state|pad:9}
      {variable}', { each: 'uses', lines: ['  {source}: {where}'] }] }] } }, { _tag: 'Internal', operation:
      'secrets.references', reason: 'plugin seam: plugins append the references they store outside config' } ] })`.
      Check the nested `each` form against `plugins/mcp/src/render.ts:20-40` before using it.
   Check: step 2 test passes.
4. `packages/runtime/src/secrets-builtin.ts`, copy of `doctor-builtin.ts`: id `secrets`, enabledByDefault true,
   description "List the secret references the configuration and plugins use and whether each is set; values never
   leave the server.", manifest operations `['secrets.list']`, permissions `['fs']`, `load` lazily imports the plugin.
   Register at the anchors in shared rule 4. Check: `pnpm exec vitest run packages/runtime/test/builtins.test.ts`.
5. UI: `packages/runtime/ui/secrets.js` Module, `settings.sections` slot, id `secrets.settings`, title `Secrets`, icon
   `key`. In the plugin setup: `serveUiFolder({ plugin: 'secrets', root })` with `root = path.resolve(yield*
   path.fromFileUrl(new URL('..', import.meta.url)))` (`project-checks/src/plugin.ts:91-94`) and `contributeUi` — both
   from dynamic `import('@maocode/docklayout/…')` like `builtins.ts:337-338`, inside the same `mcp`-style guard
   (`control.active` includes `docklayout`). View: one row per alias (alias, variable, `Set`/`Missing` with tone, uses as
   `source: where` lines), a `Refresh` button, empty state with one action (`Refresh`); a missing row shows `Export
   <variable> in the server's environment, then Refresh.` Input schema `Struct({})`.
   Test (same file): `uiContributions` with `slot: 'settings.sections'` lists `secrets.settings`; the loaded body's `init({})`
   command resolves to a `Loaded` message whose JSON excludes `value`. Knip: add `"packages/runtime": { "entry":
   ["bench/*.ts", "ui/*.js"] }` to `knip.jsonc` after the `packages/docklayout` block.
6. Regenerate + checks: `node --run sdk:gen`, `node --run docs:build`; then the done list.

## Chunk B — leftovers (executor 2)

Files owned: `plugins/leftovers/**` (new package), `plugins/{processes,runs,artifacts,workspace-jj}/src/leftovers.ts`
(new), their `src/plugin.ts` / `src/runs-plugin.ts` (one spread line each), their `package.json` (one dep), their new
`test/leftovers*.test.ts`, `packages/runtime/src/leftovers-builtin.ts` (new), `packages/runtime/package.json`,
`pnpm-lock.yaml`, plus the shared anchors above.

Design (per-key dispatch, one seam pair, owners contribute under their kind key):
`leftovers.scan` (query) and `leftovers.reap` (mutation), both `matchKey: input => input.kind`; an owner contributes
`whenLoaded(contribute(op).impl({ name: <kind>, match: { keys: [<kind>] }, run }))` (backlog precedent:
`plugins/backlog/src/plugin.ts:172-175`; `whenLoaded` keeps the owner loadable without leftovers). A scan is a read and a
reap a write, so they are two ops, not one with a mode: an agent calling `leftovers.list` must never hit a mutation
guard. `leftovers.list` fans out over the configured kinds; `leftovers.remove` groups ids by kind and calls `reap`.

1. `plugins/leftovers/package.json` (copy `plugins/prompt-stash/package.json`; deps `@maocode/kernel`,
   `@maocode/mcp`, `@maocode/docklayout`, `effect`; exports `.` and `./contracts`), `README.md` (what, kinds, config,
   recovery), `src/index.ts`, `src/contracts.ts`:
   1. `LeftoverId = String.check(isPattern(/^[a-z][a-z0-9-]*:.+$/))` (`<kind>:<key>`).
   2. `Leftover = Struct({ id, kind, title, detail /* what it is and what removing does */, since: NullOr(Int /* ms */),
      removable: Boolean, blocker: NullOr(String) /* why not, and what to do */ })`.
   3. `Criteria = { olderThanDays: Int ≥ 0, project: NullOr(String) }`.
   4. `leftoversScan` (`leftovers.scan`, query, input `{ kind, ...Criteria }`, output `Array(Leftover)`),
      `leftoversReap` (`leftovers.reap`, mutation, input `{ kind, ids: Array(LeftoverId), ...Criteria }`, output
      `Array(Outcome)`), `Outcome = Struct({ id, removed: Boolean, message: String })`. Contract for every owner: reap
      re-scans with the same criteria and touches only ids in that fresh scan with `removable: true`; any other id →
      `{ removed: false, message: 'Not a current leftover: run leftovers.list again.' }`.
   5. `leftoversList` (`leftovers.list`, query, input `{ kinds?: Array(String), olderThanDays?: Int, project?: String }`,
      output `{ items: Array(Leftover), kinds: Array(Struct({ kind, state: Literals(['ok','unavailable','failed']),
      count: Int, message: NullOr(String) })) }`), description says it is the preview `leftovers.remove` takes ids from.
   6. `leftoversRemove` (`leftovers.remove`, mutation, input `{ ids: Array(LeftoverId).check(isMinLength(1),
      isMaxLength(200)), confirm: Literal(true) /* no default */, olderThanDays?, project? }`, output `{ outcomes:
      Array(Outcome) }`), description: "Removes leftovers listed by leftovers.list … only what that list shows is touched;
      processes are stopped through processes.stop and never signalled by pid. Cannot be undone: requires confirm: true and
      runs only when the user asked."
2. Failing test first: `plugins/leftovers/test/leftovers.test.ts` with `makeKernel([leftoversPlugin({ kinds:
   ['fixture','nobody'] }), fixturePlugin])`; the fixture contributes kind `fixture` (two items, one `removable: false`)
   and records reaped ids in a `Ref`. Assert: list returns both items and `kinds` = fixture `ok` 2, nobody `unavailable`
   with a message naming the plugin to enable; remove of `['fixture:a','fixture:b','fixture:forged','nobody:x']` removes
   only `a`, each other id gets `removed: false` + message; `Schema.decodeUnknownExit(leftoversRemove.input)({ ids:
   ['fixture:a'] })` is a Failure (confirm required); `toolsExposed` marks `leftovers.list`, `leftovers.remove`
   (`destructive: true`) and the two seams `Internal`. Before: fails on import.
3. `src/plugin.ts`: `leftoversPlugin(options: { kinds?: ReadonlyArray<string>; olderThanDays?: number })`, defaults
   `kinds = ['process','workspace','jj-workspace','run','artifact']`, `olderThanDays = 7`. `list`: `Effect.forEach(kinds,
   …, { concurrency: 4 })`; `ResolutionError` with kind `MissingImpl` → `unavailable` ("Enable the plugin that owns
   <kind> leftovers, or drop it from leftovers.kinds."), any other failure → `failed` with its message (one kind never
   hides the others). `remove`: group by prefix before the first `:`, one `reap` per kind, unknown kind → outcomes with
   `removed: false`. `exposeTools` (cli paths `['leftovers']` and `['leftovers','remove']`, `positional: ['ids']` if
   CliNaming accepts an array field, else flags) and `contributeUi` + `serveUiFolder` for `ui/leftovers.js`, each wrapped so a
   kernel without mcp/docklayout still loads (`whenLoaded` is already inside both helpers). Spans: `leftovers list`,
   `leftovers remove` with kind/count attributes only. Check: step 2 passes.
4. Runtime wiring: `packages/runtime/src/leftovers-builtin.ts` (doctor-builtin shape, config `Struct({ kinds:
   optionalKey(Array(String)), olderThanDays: optionalKey(Int) })`, enabledByDefault true: nothing runs until called),
   `"@maocode/leftovers": "workspace:*"` in `packages/runtime/package.json`, anchors of shared rule 4, then
   `pnpm install --offline`. Check: builtins test passes; `node --run lint:cycles`.
5. Owner kinds. Each owner: add `"@maocode/leftovers": "workspace:*"` to its `package.json`, write `src/leftovers.ts`
   exporting the two `whenLoaded` contributions, spread them into the plugin's returned array, and calls only its own
   existing operations through `const kernel = yield* Kernel` inside `run` (contributions get `Kernel` at call time,
   `kernel-service.ts:134`). Test first in the owner's `test/`, with the owner plugin + `leftoversPlugin` in one kernel.
   1. `run` (`plugins/runs/src/runs-plugin.ts:1339` array): scan = `runsList({ states: ['waitingApproval','waiting','paused'],
      limit: 1000 })` with `updatedAt <= now - olderThanDays days`; id `run:<runId>`, title `<kind> run <runId>`, detail
      `parked (<state>) since …; removing cancels it`. Reap → `runsCancel({ runId, reason: 'leftovers.remove: parked for
      more than N days' })`. Test (`plugins/runs/test/leftovers.test.ts`, fixtures from `runs.test.ts`): a run parked on
      approval, `TestClock.adjust('8 days')`, listed; removed → `runs.get` state `cancelled`; a fresh parked run is not
      listed.
   2. `artifact` (`plugins/artifacts/src/plugin.ts`): scan pages `artifactsList` (cursor, ≤ 1000 rows) for `!pinned &&
      expiresAt !== null && expiresAt <= now`; reap → `artifactsRemove({ id, confirm: true })`. Test: `ttlSeconds: 1`
      artifact + a pinned one, `TestClock.adjust('2 seconds')`, only the first listed and removed.
   3. `workspace` (`plugins/workspace-jj/src/plugin.ts`): scan = `workspacesList({ project? })` whose thread
      `threadsGet` fails `ThreadNotFound` (purged) or has `archivedAt !== null`; `since` = archivedAt; reap →
      `workspacesRemove({ thread, confirm: true })` without `force` (it refuses unintegrated changes: that refusal is the
      outcome message). Test in a new `test/leftovers.system.test.ts` following `workspaces.system.test.ts` setup.
   4. `jj-workspace` (stale agent workspaces; workspace-jj owns jj): for each distinct recorded project (or `project`),
      `jj workspace list` entries no thread workspace record owns, whose directory is gone or whose `@` commit is older
      than `olderThanDays`; `removable` iff the held revset of `tooling/agent-workspace/agent-workspace.ts:145` (port it,
      keep a provenance comment) is empty, else `blocker` lists the held changes and says to land or abandon them. Reap:
      `jj workspace forget <name>`, then delete the directory only if it exists and contains `.jj`. Run jj through
      `makeJj` (`src/jj.ts:78`). Test in the same system test: a clean `agent-x` workspace older than the threshold is
      listed and removed; one holding a described non-empty change is listed with a blocker and survives remove.
   5. `process` (`plugins/processes/src/plugin.ts`, both return paths L67-70): scan = `processesList` with `status ===
      'orphaned'` (alive, output lost); age ignored; reap → `processesStop({ name })`. System test
      (`test/leftovers.system.test.ts`, `harness.ts`): start `node` sleeper, SIGKILL the supervisor (pid in
      `processPaths(path, home).lock` JSON) via `@maocode/host`, new kernel → listed as `process:<name>`; remove → status
      `stopped`. Same test spawns an unrelated child itself and calls remove with `process:<its name or pid>`: outcome
      `removed: false` and the child is still alive (then the test kills its own child). Finalizer: `shutdown(kernel)`.
      Timeout 15 000 with reason.
6. UI `plugins/leftovers/ui/leftovers.js`, `settings.sections`, id `leftovers.settings`, title `Leftovers`, icon `trash`:
   grouped by kind, a checkbox per removable item (44 px), blockers shown inline, kinds `unavailable/failed` as one muted
   line each, `Remove selected` → a confirm step listing each selected `title — detail`, then `leftovers.remove { ids,
   confirm: true }` and the outcomes; empty state with a `Refresh` action. Test in `leftovers.test.ts` like chunk A step 5.
7. Regenerate + checks: `node --run sdk:gen`, `node --run docs:build`; then the done list.

Cut line if time runs out: B5.4 (`jj-workspace`) may land later; the default `kinds` then reports it `unavailable`.

## Done (each executor, in its own workspace)

1. `pnpm exec vitest run <every new or edited test file>` → all pass (A: `secrets-catalog`, `builtins`; B: `leftovers`
   in five places, `builtins`).
2. `pnpm exec vitest run packages/runtime/test packages/sdk/test/codegen.test.ts docs/test` → pass.
3. `node --run audit -- plugins/leftovers` (B) / `node --run audit -- packages/runtime` (A) → no new finding.
4. `node --run typecheck`, `node --run lint` (ratchet, cycles, knip), `node --run fmt:check` → exit 0.
5. Report `Verified: <command> → <result>` per line, the "before" failure line of each new test, and `Unverified:` web
   screenshots (desktop + 390 px) of the two settings sections — the lead takes them with `verify-maocode` after merge.
