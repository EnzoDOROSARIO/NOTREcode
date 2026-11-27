> Status (2026-11-27): **Partly landed**. C (gitignored-link check), D (picker and presence proof): llwrorro; other chunks not confirmed here.

# Wave 5 plan: small gaps (X-16, X-19, BS2, PR1+PR2, plans/26 ratification)

Base: `main@origin` (the planner's working copy `thread-410c9f` is one commit behind it and holds another session's edits;
read committed files with `jj file show -r main@origin <path>`). Executors work in `node tooling/agent-workspace/main.ts <name>`.
Use `node --run <script>` (never `pnpm run`, it reinstalls and blocks). Default test timeout is 2 s: system tests set their own.
A test that times out while other suites run: rerun it alone before you debug it.

**Never touch** (other session): `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`,
and `apps/web/test/dev-session.ts` (task "browser" rewrites it). Chunks A–D do **not** edit `plans/14` or `plans/17`:
chunk E does every ledger edit after A–D land.

| Chunk | Executor | Files (disjoint)                                                                                                                           |
| ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| A     | flash-1  | `docs/src/collect.ts`, `docs/README.md`, `docs/reference/*`                                                                               |
| B     | flash-2  | `plugins/ai-accounts/src/models-routing.ts`, `plugins/ai-accounts/test/models-routing.test.ts`, `plugins/ai-accounts/README.md`, `apps/cli/src/profile.ts`, `apps/cli/test/models-cli.test.ts` |
| C     | flash-3  | `tooling/agents-md/gitignore.ts` (new), `tooling/agents-md/agents-md.ts`, `tooling/agents-md/test/*`, `docs/src/main.ts`, `plans/13-cli.md` |
| D     | flash-4  | `apps/web/test/agent-presets.system.test.ts` (new), `apps/web/test/presence.system.test.ts` (new), `apps/web/artifacts/{presets,presence}-*.png`, `plugins/agent-presets/README.md`, `plugins/presence/README.md` |
| E     | lead     | `plans/09-decisions.md`, `plans/26-tool-context.md`, `plans/14-gap-audit.md`, `plans/17-verification-debt.md` (after A–D)                |

---

## Chunk A — X-16: subscriptions in the operations reference

**Root cause (measured 2026-11-25).** The registry already publishes them: on a boot with every built-in on,
`mao ops run operations.contracts '{}' --json` lists 457 operations, `agents.mail.watch`, `backlog.watch`, `goals.watch`,
`presence.changed` and `plugins.outcomes` (all `subscription`) included. `docs/src/collect.ts` never asks it: it merges
`mao ops --json` (static table, 256 ops, none of the five) with `tools.list {scope:'all'}` (439, unary only), so exactly
those 5 are missing. Same root cause makes `docs/reference/catalog.json` list `goals.watch` / `presence.changed` as
`"kind": "stream", "description": ""` (catalog falls back to `'stream'` when the static table lacks the id). No registry
change needed: the CLI seam is `operations.contracts`; the fix is that the docs read it.

Before: `grep -c 'goals.watch' docs/reference/operations.md` → `0`.

1. `docs/src/collect.ts`, after `export type Operation = …` (line ~14), add:
   ```ts
   /** `operations.contracts`: every operation in a booted generation, streams and subscriptions of loaded plugins included. */
   const ContractManifest = Schema.Struct({ operations: Schema.Array(Operation) })
   ```
   (Struct ignores the extra keys `fingerprint`, `input`, `output`, `error`.)
2. Replace `publishedOperations` (line ~201) with a one-object-argument version that layers static → contracts → tools:
   ```ts
   const publishedOperations = (sources: {
     readonly staticOperations: ReadonlyArray<Operation>
     readonly contracts: ReadonlyArray<Operation>
     readonly all: ToolsList
   }): ReadonlyArray<Operation> => {
     const operations = new Map(sources.staticOperations.map(operation => [operation.id, operation] as const))
     for (const operation of sources.contracts) if (!operations.has(operation.id)) operations.set(operation.id, operation)
     for (const tool of sources.all.tools)
       if (!operations.has(tool.operation)) operations.set(tool.operation, { id: tool.operation, kind: tool.kind, description: tool.description })
     return [...operations.values()]
   }
   ```
   Update its doc comment: "…plus every contract a boot with every built-in on registers (`operations.contracts`, streams
   and subscriptions of lazily loaded plugins included) plus `tools.list { scope: 'all' }`…".
3. In `collectInstallation`'s `Effect.all` add
   `contracts: mao({ repo, args: ['ops', 'run', 'operations.contracts', '{}', '--json'], schema: ContractManifest, config: boot }),`
   then `operations: publishedOperations({ staticOperations: on.operations, contracts: on.contracts.operations, all: on.all }),`
   and in `catalog` set `operations: registry.operations` (was `on.operations`) so the catalog gets the real kind/description.
   Update the `CatalogRegistry.operations` doc comment accordingly.
4. `docs/README.md` line 30 (Operations row): replace the source text with
   "`mao ops --json` (the static contract table) merged with `operations.contracts` and `tools.list { scope: 'all' }` on a
   boot with every built-in on (contracts, streams and subscriptions included, of plugins only a boot loads), plus
   `tools.exposed` … and `tools.list` (what is exposed)." Delete the sentence "A subscription of a lazily loaded plugin is
   in neither output, so the catalog lists it and this page cannot." Keep the table aligned (pad cells; `docs/` is not under oxfmt).
5. `node --run docs:build` (~25 s + Astro). Inspect `jj diff --stat`: expect `docs/reference/operations.md` and
   `docs/reference/catalog.json` to change. If other reference files drift for unrelated reasons, keep them (the gate
   needs them current) and say so in the report.
6. Proof: `grep -c 'goals.watch\|presence.changed\|backlog.watch\|agents.mail.watch' docs/reference/operations.md` → ≥4;
   `grep -A1 '"id": "goals.watch"' docs/reference/catalog.json` shows `"kind": "subscription"`.

**Done:** `node --run docs:check` → `docs are current: …`; `pnpm exec vitest run docs/test/reference.test.ts docs/test/catalog.test.ts` green;
`pnpm exec vitest run --project system docs/test/docs-current.system.test.ts` green (rerun alone if it times out).

---

## Chunk B — X-19: `mao models list` sees an ai-accounts API key

**Root cause (reproduced 2026-11-25, scratch `MAOCODE_HOME`).** `mao accounts add --kind api --provider deepseek --secret secret:DEEPSEEK_KEY --id ds`
succeeds, `mao plugins list` shows `● ai-accounts` enabled, yet `mao models list` prints `no account	deepseek/deepseek-chat`.
`aiAccountsModelsPlugin()` (`plugins/ai-accounts/src/models-routing.ts:98`, the `models.list` finalize + `models.account`
impl + `models.invoke` fallback) is **never loaded by any profile**: `aiAccountsEntry` (`apps/cli/src/profile.ts:343`,
`load:`) returns only `aiAccountsPlugin(config)`. So it is not "only when loaded": it never runs, and turns do not route
through ai-accounts keys either (the missing-account hint even suggests `accounts.add`). Decision: load the routing plugin
with the ai-accounts built-in; `models list` then reports exactly what a turn would use. With ai-accounts disabled the
accounts are not used by turns, so "no account" stays correct there. The routing plugin must not break a profile where
`models` is off (`mao setup` boots `['sessions','ai-accounts']`): the kernel rejects a generation with contributions to an
unregistered operation, so wrap them in `whenLoaded` (`packages/kernel/src/when-loaded.ts`, used by webmcp/artifacts).

1. Failing tests first:
   a. `apps/cli/test/models-cli.test.ts`: add inside the `describe`, modeled on the "accounts list renders ON" test:
      ```ts
      it.live(
        'an API key added with accounts add marks its provider ready in models list',
        () =>
          Effect.gen(function* () {
            const dirs = yield* scratch
            const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
            const added = yield* mao(['accounts', 'add', '--kind', 'api', '--provider', 'deepseek', '--secret', 'secret:DEEPSEEK_API_KEY', '--id', 'ds'])
            assert.isTrue(added.success, added.output)
            const listed = yield* mao(['models', 'list', '--provider', 'deepseek'])
            assert.isTrue(listed.success, listed.output)
            assert.include(listed.stdout, 'ready\tdeepseek/deepseek-chat', 'an ai-accounts API key serves its provider')
          }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
        // Two CLI boots on a scratch home.
        30_000,
      )
      ```
   b. `plugins/ai-accounts/test/models-routing.test.ts`: add a test that `accountsKernel({ plugins: [aiAccountsModelsPlugin()] })`
      (no models plugin; read `test/harness.ts` for the exact shape) builds and `kernel.invoke(accountsList, {})` answers `[]`.
   Run both: `pnpm exec vitest run apps/cli/test/models-cli.test.ts -t 'accounts add marks'` → FAIL (`no account`);
   `pnpm exec vitest run plugins/ai-accounts/test/models-routing.test.ts` → the new test FAILS (UnknownOperation `models.list`).
2. `plugins/ai-accounts/src/models-routing.ts`: import `whenLoaded` from `@maocode/kernel`; wrap each of the three
   contributions in `aiAccountsModelsPlugin`'s `setup: Effect.succeed([...])`: `whenLoaded(contribute(modelsAccount).impl({…}))`,
   `whenLoaded(contribute(modelsInvoke).around({…}))`, `whenLoaded(contribute(modelsList).finalize({…}))`. Bodies unchanged.
   Update the doc comment: "Loaded with the ai-accounts built-in; contributes nothing when the models plugin is off."
   → test 1b passes.
3. `apps/cli/src/profile.ts` `aiAccountsEntry` → `load`:
   ```ts
   const { aiAccountsModelsPlugin, aiAccountsPlugin } = await import('@maocode/ai-accounts')
   return [withSetupServices<SqlClient.SqlClient, PlatformServices>(aiAccountsPlugin(config), options.platform), aiAccountsModelsPlugin()]
   ```
   (if the array type complains, check `BuiltinPlugin['load']`'s return type; `aiAccountsModelsPlugin()` needs no services.)
   → test 1a passes.
4. `plugins/ai-accounts/README.md` line 18 table row: add "Loaded by the `ai-accounts` built-in next to `aiAccountsPlugin`;
   without the models plugin it contributes nothing." Do not change the built-in's `description` strings (they feed
   `docs/reference/catalog.json`).

**Done:** `pnpm exec vitest run apps/cli/test/models-cli.test.ts plugins/ai-accounts/test plugins/models/test` green;
`pnpm exec vitest run apps/cli/test/artifacts.test.ts` green (models list artifacts unchanged); `node --run typecheck` clean.
Manual repro from the root-cause paragraph now prints `ready	deepseek/deepseek-chat`.

---

## Chunk C — BS2: refuse a markdown link into a gitignored path

**Goal.** Wave 4 broke `docs-current`/`build-deterministic`/`serve` because `plugins/compute-microvm/README.md` linked
`../../verification/results/…` (ignored by `verification/.gitignore: results/`): the file exists on the author's machine
only, so stat-based link checks pass locally. Measured on main: one more such link remains,
`plans/13-cli.md:96` → `../node_modules/effect/dist/Schema.d.ts` (root `.gitignore: node_modules/`). Repo ignore files:
`/.gitignore`, `docs/site/.gitignore`, `verification/.gitignore`; no negations, no `**`. The rule lives once in
`tooling/agents-md/gitignore.ts`; `checkLinks` (plans, skills, AGENTS.md) and the docs check (READMEs, guide) both use it.

1. New `tooling/agents-md/gitignore.ts`:
   ```ts
   import { Effect, FileSystem, Path } from 'effect'

   /** One `.gitignore` line, with the repository-relative directory holding the file (`''` for the root). */
   export interface IgnoreRule { readonly base: string; readonly pattern: string }

   const globSegment = (glob: string) =>
     new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`, 'u')

   /** Git's matching for the subset this repository uses: `name/` (directories only), `*.ext`, anchored `a/b/`. Negations (`!`) are not supported and skipped. */
   export const isIgnored = (input: { readonly rules: ReadonlyArray<IgnoreRule>; readonly path: string; readonly directory: boolean }): boolean =>
     input.rules.some(rule => {
       if (rule.base !== '' && !input.path.startsWith(`${rule.base}/`)) return false
       const segments = (rule.base === '' ? input.path : input.path.slice(rule.base.length + 1)).split('/')
       const directoryOnly = rule.pattern.endsWith('/')
       const pattern = rule.pattern.replace(/^\//, '').replace(/\/$/, '')
       // A directory-only pattern matches an ancestor, or the target itself when it is a directory.
       const last = directoryOnly && !input.directory ? segments.length - 1 : segments.length
       if (pattern.includes('/')) {
         const anchored = globSegment(pattern)
         return segments.slice(0, last).some((_, index) => anchored.test(segments.slice(0, index + 1).join('/')))
       }
       const name = globSegment(pattern)
       return segments.slice(0, last).some(segment => name.test(segment))
     })

   /** Parses one `.gitignore`: blank lines, comments and negations dropped. */
   export const parseGitignore = (input: { readonly base: string; readonly text: string }): ReadonlyArray<IgnoreRule> =>
     input.text.split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#') && !line.startsWith('!'))
       .map(pattern => ({ base: input.base, pattern }))

   /** A checker reading the `.gitignore` of each ancestor directory of a path once (cached), relative to `root`. */
   export const makeIgnoreCheck = Effect.fn('gitignore make check')(function* (input: { readonly root: string }) { … })
   ```
   `makeIgnoreCheck({ root })` (one object argument) returns `(input: { path: string; directory: boolean }) => Effect<boolean>`:
   for every ancestor dir of `path` (`''`, `a`, `a/b`, …) read `<root>/<dir>/.gitignore` with
   `fs.readFileString(...).pipe(Effect.orElseSucceed(() => ''))`, cache rules per dir in a `Map`, then call `isIgnored`.
   Paths are `/`-separated repository-relative (use `path.join` only for the filesystem read). The `…` body above is
   yours to write from this description; keep the `Effect.fn` span name and make its argument `{ root }`.
2. Failing tests first, `tooling/agents-md/test/gitignore.test.ts` (new):
   a. `isIgnored` table: rules `[{base:'verification',pattern:'results/'},{base:'',pattern:'node_modules/'},{base:'',pattern:'*.db'},{base:'docs/site',pattern:'src/content/docs/'}]`;
      ignored: `verification/results/2026.md`, `verification/results` (directory: true), `node_modules/effect/dist/Schema.d.ts`,
      `plugins/x/node_modules/a.js`, `a/b/x.db`, `docs/site/src/content/docs/a.md`;
      not ignored: `verification/results.md`, `verification/README.md`, `x.dbx`, `docs/src/content/docs/a.md`, `verification/results` (directory: false).
   b. `checkLinks` fixture (temp dir via `fs.makeTempDirectoryScoped`, as in `agents-md.test.ts` ~line 60–90): files
      `verification/.gitignore` = `results/\n`, `verification/results/run.md`, `plans/a.md` = `[run](../verification/results/run.md) and [ok](b.md)`,
      `plans/b.md`. Expect `dead` = `[{ file: 'plans/a.md', target: '../verification/results/run.md', reason: 'ignored-file' }]`.
   Before step 3, (b) fails (`dead: []`) and the import of `gitignore.ts` fails for (a).
3. `tooling/agents-md/agents-md.ts`: `DeadLink.reason` gains `'ignored-file'` (doc: "exists here but is gitignored:
   machine-local, absent in a clean checkout"); in `checkLinks` build `const ignored = yield* makeIgnoreCheck({ root: input.root })`
   once; right after the `Option.isNone(info)` block: `if (yield* ignored({ path: target, directory: info.value.type === 'Directory' })) { dead.push({ file, target: asWritten, reason: 'ignored-file' }); continue }`.
   Update the repo-wide test's failure message in `agents-md.test.ts` (~line 125) to add: "…or a link points into a
   gitignored path (verification/results/, node_modules/): cite it as code text instead."
4. Run `pnpm exec vitest run tooling/agents-md` → the repo-wide test now FAILS on `plans/13-cli.md` (expected). Fix
   `plans/13-cli.md:96`: replace `` ([Effect 4.1 `Schema.d.ts:12388`](../node_modules/effect/dist/Schema.d.ts)) `` with
   `` (Effect 4.1 `node_modules/effect/dist/Schema.d.ts:12388`) ``. Rerun → green.
5. `docs/src/main.ts` (~line 222–234): import `makeIgnoreCheck` from `'../../tooling/agents-md/gitignore.ts'`; in the stat
   pass, after a successful stat, if ignored → `kinds.set(relative, undefined)` and add `relative` to a new
   `const ignoredPaths = new Set<string>()`. Then
   `linkProblems = generated.missing.map(link => ignoredPaths.has(link.target) ? \`/${link.page} links to ${link.target}, which is gitignored (machine-local; cite it as code text or commit it)\` : <existing message>)`.
   Catalog `exists` keeps using `kinds`, so a screenshot in an ignored path also fails.
6. Proof for the docs side (temporary, not committed): append `[r](../../verification/results/2026-11-24.md)` to
   `plugins/compute-microvm/README.md`; create `verification/results/2026-11-24.md` if absent; `node --run docs:check` → fails naming "which is gitignored". Revert the
   line (`jj diff` must not show it) and rerun → passes (or only reports chunk-A staleness if A has not landed: say so).

**Done:** `pnpm exec vitest run tooling/agents-md` green (new tests included); `node --run typecheck` clean;
`node --run lint` passes (knip may flag the new file's exports: all three exported functions are imported by tests or main.ts;
do not export `IgnoreRule` unless used outside).

---

## Chunk D — PR1 + PR2: browser proof of the preset picker and the presence chip

Both modules mount in `thread.header.actions` for an open thread. Do not use the sidebar `Threads` button or new
navigation helpers: create and open the thread through the WebMCP driver (`pageTools` from `@maocode/webmcp/driver`,
read-only use; `openSession(script, { browserArgs: webmcpBrowser })`), exactly as `apps/web/test/webmcp.system.test.ts`
lines 41–110 do (`tools.ready([...])`, `threads.create {title}` → `{id}`, `page.thread.open {threadId}` → `{thread:{panel}}`,
then on the phone `page.layout.activate {panel}`). Only use `openSession`, `open`, `paths.shoot`, `seeAttached`, `seeText`,
`fill`, `press`, `platform`, `webmcpBrowser`, `Viewport` from `dev-session.ts` (if task "browser" renamed one, adapt).
Viewports: desktop 1280×800, phone 390×844 `touch: true`. Screenshots via `paths.shoot(page, …)` (writes only with `MAOCODE_SCREENSHOTS=1`).

**Selectors (from the modules).** Picker: `span[data-agent-preset="<id>|none"]` wrapping
`select[aria-label="Agent preset for the next turn"]`, options `inherit`, `none`, `reviewer`, `planner` (built-ins,
`plugins/agent-presets/src/builtin-presets.ts`). Chip: `[data-presence="alone"]` (empty span), `[data-presence="watching"]`
with a button whose text ends `N watching`; clicking it opens `ul[aria-label="Watching this thread"]`.

**Important fact for PR2.** The chip hides the viewer's own participant across all their tabs (`othersOf`), so two
browser pages of the local user are one person: both show `alone`. The ledger's "two contexts show 2 watching" cannot
happen. A second watcher is an active agent run (`includeRuns: true`, run `waitingApproval` → `run:<id>`). The chip
refreshes on its heartbeat (`heartbeatMillis` 10 000): waits use `timeout: 0` helpers and the test timeout covers ≤10 s per change.

1. `apps/web/test/agent-presets.system.test.ts` (new). Script `JSON.stringify([{ text: ['Noted.'] }])`. Per viewport:
   create thread `Presets ${viewport.name}`, open it; `seeAttached(page, '[data-agent-preset] option[value="reviewer"]')`;
   assert the select's value is `inherit` (`page.locator('select[aria-label="Agent preset for the next turn"]').inputValue()`);
   shoot `presets-${name}-01-picker.png`; `selectOption('reviewer')`; `seeAttached(page, '[data-agent-preset="reviewer"]')`;
   shoot `presets-${name}-02-chosen.png`; then `page.reload()`, wait `#connection[data-status="connected"]` attached,
   `tools.ready(['page.thread.open'])`, reopen the same thread, `seeAttached('[data-agent-preset="reviewer"]')` (the choice
   persisted server-side via `agentPresets.set`). Finally `assert.deepStrictEqual(pageErrors, [])`. Timeout `90_000` with
   a one-line reason comment.
2. `apps/web/test/presence.system.test.ts` (new). Script, per viewport `match = \`\\(${name}\\)\``:
   `{ match, text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { match, text: ['Saved.'] }`
   (same tool as `steer-approval.system.test.ts`). Per viewport: page A = `open(viewport)`, create thread
   `Presence ${name}`, open it on A; page B = `open(viewport)` (new context), `pageTools(B).ready(['page.thread.open'])`, open
   the same thread id on B (+ activate on phone). Assert both `[data-presence="alone"]` (one person, two tabs); shoot A
   `presence-${name}-01-alone.png`. On A `fill('#message-draft', \`Write a note (${name})\`)`, `press Enter`,
   `seeText(A, '#approval', 'Demo write')`. Then on both pages `seeText(page, '[data-presence="watching"]', '2 watching')`;
   click the chip button on A, `seeText(A, 'ul[aria-label="Watching this thread"]', 'agent')`; shoot A
   `presence-${name}-02-watching.png`. Click `Approve` on A (`getByRole('button', { name: 'Approve', exact: true })`),
   `seeText(A, '#messages', 'Saved.')`, then both pages `seeAttached('[data-presence="alone"]')` (live update after the run
   ends); close both pages. `pageErrors` empty. Timeout `120_000` (two contexts, two heartbeats ≤10 s each, two viewports).
3. Can-fail check: these prove shipped code, so run each once with a wrong expectation (`3 watching`; `planner`
   instead of `reviewer` after the reload) → the test times out; restore and record both runs.
4. Run each alone: `pnpm exec vitest run --project system apps/web/test/agent-presets.system.test.ts` and
   `… apps/web/test/presence.system.test.ts` → green. Then with `MAOCODE_SCREENSHOTS=1` to write the 8 PNGs into
   `apps/web/artifacts/`; open two of them (`read_image`) to check the chip/picker is visible at 390 px. If the header hides
   them on the phone, do NOT edit `thread-view.ts` (other session): report it as a finding.
5. READMEs: `plugins/agent-presets/README.md` line ~141 "Open: the web picker has no screenshot yet …" → replace with
   "Browser proof: `apps/web/test/agent-presets.system.test.ts`, screenshots `apps/web/artifacts/presets-{desktop,phone}-0{1,2}-*.png`."
   and link the test near line 78. `plugins/presence/README.md` "Open items" 4 → delete it and add under `## Tests`:
   "Browser proof: `apps/web/test/presence.system.test.ts` (two tabs of one person stay `alone`; an agent run waiting on
   an approval shows `2 watching` on both and clears after the run), screenshots `apps/web/artifacts/presence-*.png`."
   Use markdown links to files that are committed (artifacts are committed; never link `verification/results/`).

**Done:** both system tests green alone; 8 PNGs present (`ls apps/web/artifacts/presets-* apps/web/artifacts/presence-*`);
`pnpm exec vitest run tooling/agents-md` green (README links resolve); `node --run lint` clean for the two new files.

---

## Chunk E — ledger and plans/26 ratification (lead, after A–D)

1. `plans/26-tool-context.md` line 9: `` Status: `PREFERRED`, built and tested, awaiting ratification ([09](09-decisions.md)). ``
   → `` Status: `DECIDED`, built and tested, ratified by the user 2026-11-25 ([09](09-decisions.md)). ``
2. `plans/09-decisions.md` line 132 (row "Tool context per channel"): status cell
   `` `PREFERRED` (assistant 2026-11-25, awaiting ratification) `` → `` `DECIDED` (user 2026-11-25) ``; last cell append
   `, ratified by the user 2026-11-25`. Then `node_modules/.bin/oxfmt plans/09-decisions.md plans/26-tool-context.md --config .oxfmtrc.json` realigns the table.
3. `plans/14-gap-audit.md` rows X-16, X-18, X-19 (lines ~499–502): status `open` → `done` with "wave 5: …" evidence
   (A: docs read `operations.contracts`; D: the two system tests + PNGs; B: ai-accounts loads its models routing,
   `models-cli.test.ts`). Correct X-19's cause text (the routing plugin was never loaded, not "only when loaded").
4. `plans/17-verification-debt.md`: retire rows PR1, PR2 (proof exists and the README lines link it) and BS2 (rule +
   `tooling/agents-md/test/gitignore.test.ts`). Retiring = delete the row (file rule line 17).
5. `node --run fmt` then `pnpm exec vitest run tooling/agents-md` green.

## Final checks (lead, once, after integration)

`node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run docs:check` (→ `docs are current`),
`pnpm exec vitest run tooling/agents-md apps/cli/test/models-cli.test.ts plugins/ai-accounts/test docs/test/reference.test.ts`,
the two new web system tests alone, then `node --run test` once.

## Traps

1. `node --run x -- args` (a bare arg after the script is dropped). 2 s default timeout: every new system test sets its own with a reason.
2. Chunk A's `docs:build` spawns ~10 `mao` boots: under load a collect call can hit its 120 s timeout; rerun alone.
3. Chunk C, step 6 touches a README only temporarily; `jj diff` must not contain it. Chunk C changes `docs/src/main.ts`,
   chunk A changes `docs/src/collect.ts`: no overlap; both runs of `docs:check` may report the other chunk's staleness until both land.
4. Chunk B: `contribute(...)` inside `whenLoaded` keeps `name`/`strength`; do not reorder the three contributions.
5. Chunk D: `<option>` elements may count as hidden to Playwright; use `seeAttached` for options, `seeText` only on visible nodes.
