> Status (2026-11-27): **Landed**. A (catalog and rate-limit backoff), B (advisor): uyrwpyrv, qskptqys.

# advisor-models: model catalog + retry-after (wave6 task 6) and advisor (wave6 task 8)

Planner p-advisor-models, 2026-11-26. Base `main@origin` = `deaf7fb2` (§9.12 reasoning-default `6b766ac1` already in it).
Two independent chunks: **A → GPT-6.1 Terra (Codex)**, **B → DeepSeek Flash**. Disjoint files (see each "Touch only").

## Evidence (measured at the base)

1. `rg contextWindow` (src): only `plugins/agent-loop/src/settings.ts:123-133` (`compactionOf`, hand default 200 000,
   `windowOf(model)` used at `turn.ts:292`, `compaction.ts:73`, `context-report.ts:52`).
2. `rg retryAfter plugins/models` → 0 hits. `ModelError` (`contracts.ts:152`) has no delay field. Retries exist only inside
   the `fallback` around (`models-plugin.ts:97-133`, `ExecutionPlan` step `attempts`, no delay) and only when a chain is set.
3. effect 4.1.5 providers already parse the header: `@effect/ai-{anthropic,openai,openai-compat}/src/internal/errors.ts`
   put `retryAfter: Duration` on `AiError.RateLimitError` (429). A 503 is `InternalProviderError` whose
   `http.response.headers['retry-after']` is raw: parse with `Headers.parseRetryAfter` + `Headers.retryAfterDelay(r, now)`
   (`effect/http` Headers.ts:895,943).
4. models.dev: `curl https://models.dev/api.json` = 6.8 MB, 326 providers, **MIT** (github sst/models.dev LICENSE). Keys
   match maocode ids as `<provider>/<key>`: `opencode-go/deepseek-v4.1-flash` → `limit {context 1000000, output 384000}`,
   `cost {input .15, output .6, cache_read .003}` ($/M). Trimmed to the 5 known providers (`knownProviderIds`,
   `providers.ts:14`): **480 models, 30 309 bytes JSON**. `deepseek/deepseek-chat|reasoner` are not in models.dev (keep hand prices).
5. Prices today: hand `CatalogEntry.price` per provider + `models.prices` override (`provider.ts:204-205`). `models.list`
   output has `price`, no window.
6. No advisor anywhere. Budgets guard `models.invoke` by default (`plugins/budgets/src/plugin.ts:33`), so a nested
   `models.invoke` is budget-admitted for free. Members rights table: `plugins/members/src/policy.ts:42`.
   Exposure groups: `packages/runtime/src/exposure.ts` (`adminOperations`, `uiOperations`, `exposureOf`).

## Common rules for both executors

1. Read `.tmp/wave5-executor-brief.md` (workspace setup, `jj new main@origin`, `pnpm install --offline --frozen-lockfile`
   — chunk B drops `--frozen-lockfile` once, after adding the new package).
2. Never touch: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
   `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/*`, `VISION.md`, `.agents/skills/real-model-ui-qa`.
3. Every new test: run it once **before** the implementation and paste the failure line in your report.
4. `node --run`, not `pnpm run`. Tests: `pnpm exec vitest run <file> --run`. Default timeout 2 s; no sleeps; time via `TestClock`.
5. Security/exposure changes go in **their own revision** (title names it), never inside the feature revision:
   `jj describe -m ...`, then `jj new` (on your own `@`, nothing else) for the next revision.
6. No `catchCause`/`orElseSucceed`/`Effect.ignore`/blanket `mapError`. Keep `ModelError` and thread `ReadError` tags as they are.

---

## Chunk A — models catalog, compaction window, retry-after (executor: GPT-6.1 Terra)

Touch only: `plugins/models/{src,test,scripts,README.md}`, `plugins/agent-loop/src/{settings.ts,turn.ts,compaction.ts,context-report.ts}`,
`plugins/agent-loop/test/compaction.test.ts`, `plugins/config/src/registry.ts` (two lines), `packages/runtime/src/exposure.ts`
(+ its test, separate revision), root `package.json` (one script), `packages/sdk/src/generated/operations.ts` (regenerated).

### A1. Catalog decoding (`plugins/models/src/catalog.ts`, new)
1. `ModelLimits = Schema.Struct({ contextWindow: PositiveInt, maxOutputTokens: Schema.NullOr(PositiveInt) })`.
2. `ModelsDevModel = Schema.Struct({ limit: Schema.optionalKey(Schema.Struct({ context: Schema.Number, output: Schema.optionalKey(Schema.Number) })), cost: Schema.optionalKey(Schema.Struct({ input: Schema.Number, output: Schema.Number, cache_read: Schema.optionalKey(Schema.Number) })) })`
   and `ModelsDevProvider = Schema.Struct({ models: Schema.Record(Schema.String, Schema.Unknown) })`; the document is
   `Schema.Record(Schema.String, Schema.Unknown)`. Decode each provider, then **each model on its own**
   (`Schema.decodeUnknownOption(ModelsDevModel)`): a malformed model is skipped and counted, never fails the whole file
   (expected-shape skip, not error swallowing: return `{ entries, skipped }`).
3. `CatalogRow = { id: string, limits: ModelLimits, price: Price | null }`; `fromModelsDev({ document, providers }): { rows, skipped }`
   keeps providers in `providers`, rows with `limit.context > 0`; price via existing `dollarsPerMillion(input, output, cache_read ?? input)`
   (`provider.ts:181`, export it if not exported).
4. Test `plugins/models/test/catalog.test.ts`: a 3-model fixture object (one valid, one without `limit`, one with
   `cost.input: "x"`) → 1 row with `contextWindow`, `price.inputPerMillion === 150_000` for `.15`, `skipped === 2`.

### A2. Bundled snapshot (generated, lazy)
1. `plugins/models/scripts/catalog-snapshot.ts` (knip already treats `plugins/*/scripts/*.ts` as entries): reads a path
   argument or fetches `https://models.dev/api.json` with `effect/http` `HttpClient` + `FetchHttpClient`, runs
   `fromModelsDev({ providers: [...knownProviderIds] })`, writes `plugins/models/src/catalog-snapshot.ts` with Effect
   `FileSystem` (`NodeServices.layer` at the entry; **no `node:` imports**). Output shape:
   `// Generated by plugins/models/scripts/catalog-snapshot.ts from https://models.dev/api.json (MIT, models.dev). Do not edit.`
   `export const catalogSnapshot = { fetchedAt: <epoch ms>, rows: [[id, context, output|null, inPerM|null, outPerM|null, cachedPerM|null], ...] } as const`
   (tuples keep it ~30 KB; oxfmt it after writing).
2. Root `package.json`: `"models:snapshot": "node plugins/models/scripts/catalog-snapshot.ts"`. Run it once; commit the output.
   Check: `rg -c "anthropic/claude-opus-4-5" plugins/models/src/catalog-snapshot.ts` → 1; file < 60 KB (`wc -c`).
3. The snapshot is imported **only** via `await import('./catalog-snapshot.ts')` inside `Effect.promise` on first use
   (never at module top, never in setup): golden rule 10.

### A3. Catalog service inside the models plugin + `models.limits` + `models.list` fields
1. `contracts.ts`: add to `ModelInfo` `contextWindow: Schema.optionalKey(PositiveCount)` and `maxOutputTokens: Schema.optionalKey(PositiveCount)`.
   New query `modelsLimits = defineOperation({ id: 'models.limits', kind: 'query', description: 'Context window and maximum output of a model from the model catalog (models.dev snapshot, or the last models.catalog.refresh). Null when the catalog does not know it.', input: Schema.Struct({ model: Schema.String }), output: Schema.NullOr(ModelLimits) })`.
   New mutation `modelsCatalogRefresh` id `models.catalog.refresh`, input `{}`, output `{ models: Count, skipped: Count, fetchedAt: Int, source: String }`,
   error `CatalogRefreshFailed` (`Schema.TaggedError`, `{ message, hint }`), description ends with
   `Fetches over the network; runs only when the user asked.` Export all from `index.ts`.
2. `config.ts` `ModelsSettings`: `catalog: Schema.optionalKey(Schema.Struct({ url: Schema.optionalKey(Schema.String) }))` (default `https://models.dev/api.json`). Registry line in `plugins/config/src/registry.ts` next to
   `models.prices`: `'models.catalog': { description: 'Where models.catalog.refresh reads context windows and prices (models.dev JSON).' }`.
3. `models-plugin.ts` setup: `const sql = yield* Effect.serviceOption(SqlClient.SqlClient)` and
   `const http = yield* Effect.serviceOption(HttpClient.HttpClient)`. A lazily built `Map<id, CatalogRow>`
   (`Effect.cached`): snapshot rows, then rows from table `models_catalog (id TEXT PRIMARY KEY, context_window INTEGER NOT NULL, max_output INTEGER, input_pm INTEGER, output_pm INTEGER, cached_pm INTEGER, fetched_at INTEGER NOT NULL)`
   override them when `sql` is Some. Create the table on first read/refresh (`CREATE TABLE IF NOT EXISTS`), not at boot.
   After a refresh, replace the cached map (use a `Ref` holding the cached effect).
4. Contributions: `contribute(modelsLimits).impl({ name: 'catalog', strength: 'default', … })`;
   `contribute(modelsList).finalize({ name: 'catalog-limits', band: 'outermost', map })` fills `contextWindow`/`maxOutputTokens`
   and `price` **only when `price === null`** (precedence: `models.prices` > provider hand price > catalog). `band: 'outermost'`
   makes it run after the providers' `catalog` finalizers (finalizers run reversed, `packages/kernel/src/plan.ts:274`); the
   A3 test proves the order.
5. Refresh impl: `http` None → `CatalogRefreshFailed` hint `Provide an HttpClient (the CLI and web profiles do).`;
   non-2xx / decode failure → `CatalogRefreshFailed` hint `Check models.catalog.url, or keep using the bundled snapshot.`;
   `sql` None → keep in memory only and say so in `source`. Span: `models catalog refresh` with `catalog.models`, `catalog.skipped`.
6. Wiring: `providers.ts` `modelsPlugins`: give the models plugin the fetch client too:
   `withSetupServices(modelsPlugin(), Layer.merge(fetchClient, Layer.succeed(ModelsConfig, settings)))`.
7. Tests in `plugins/models/test/catalog.test.ts` (sqlite via `@effect/sql-sqlite-node` in-memory, already a devDependency):
   1. `models.list` reports `contextWindow: 200000` for `anthropic/claude-opus-4-5` and keeps the hand price
      (`inputPerMillion 5_000_000`), while `opencode-go/deepseek-v4.1-flash` gets `contextWindow: 1000000`.
   2. `models.limits { model: 'scripted/default' }` → `null`.
   3. Refresh against a local server (`NodeHttpServer.layerTest`, copy `echoingProvider` from `secrets.test.ts:18`) serving a
      2-model document with `models: { 'claude-opus-4-5': { limit: { context: 1234 } } }` under `anthropic`, settings
      `catalog.url` = that server → `models.limits` then says 1234; a second kernel on the same sqlite DB also says 1234
      (persisted); a 500 answer fails with `CatalogRefreshFailed` and limits still say 1234.
   4. Boot does not create the table: `SELECT name FROM sqlite_master WHERE name='models_catalog'` empty right after
      `makeKernel` (pattern: `members.test.ts` "boot creates no membership table").

### A4. Compaction reads the real window (`plugins/agent-loop`)
1. `settings.ts:116,133`: `windowOf: (model: string, catalogWindow: number | null) => number` =
   `compactionSettings.contextWindows?.[model] ?? catalogWindow ?? contextWindow`. Update the doc on
   `contextWindow` in `settings-contracts.ts:69`: "for models neither `contextWindows` nor the model catalog knows". (That
   file is allowed for this one comment line.)
2. `turn.ts:292`, `compaction.ts:73`, `context-report.ts:52`: before `windowOf`, `const limits = yield* invoke(modelsLimits, { model })`
   (import from `@maocode/models`; agent-loop already depends on it) and pass `limits?.contextWindow ?? null`. Let its error
   fail the step (no catch).
3. Test in `plugins/agent-loop/test/compaction.test.ts`: a kernel with a scripted provider whose model id is
   `anthropic/claude-opus-4-5`-shaped is awkward; instead add a provider id the snapshot knows via
   `scriptedModels({ provider: 'opencode-go', models: ['deepseek-v4.1-flash'], … })` and **no** `contextWindow` setting:
   a ~300 000-token prompt (pad a tool result) does **not** compact (window 1 000 000 × 0.8), while the same prompt on
   `scripted/default` (falls back to 200 000) does. Before the change both compact → that is the failing-first evidence.
   If the prompt is too slow to build under 2 s, use `compaction: { threshold: 0.05 }` and a ~60 000-token prompt
   (1 000 000 × .05 = 50 000 vs 200 000 × .05 = 10 000).

### A5. Retry-after with bounded backoff
1. `contracts.ts` `ModelError`: add `retryAfterMillis: Schema.optionalKey(Count)` (doc: "what the provider asked to wait, when it said").
2. `errors.ts` `fromAiError(error, target)` gets `now: number` in `Target`. RateLimitError → `Duration.toMillis(reason.retryAfter)`;
   InternalProviderError with status 503/529 and a `retry-after` header → `Headers.parseRetryAfter` + `retryAfterDelay(…, now)`.
   `provider.ts:333`: replace `Stream.mapError(error => fromAiError(…))` with
   `Stream.catch(error => Stream.fromEffect(Effect.flatMap(Clock.currentTimeMillis, now => Effect.fail(fromAiError(error, { ...target, now })))))`
   (only `AiError` reaches it; keep the type).
3. `ModelsSettings.retry: Schema.optionalKey(Schema.Struct({ retries: Int 1..10, baseDelayMillis: Int ≥ 0 (default 1000), maxDelayMillis: Int > 0 (default 30000) }))`,
   registry line `'models.retry': { description: 'Retry a rate-limited or overloaded call: waits retry-after (else exponential), never longer than maxDelayMillis.' }`.
   **Off when unset** (today's behavior is no wait; keep defaults, AGENTS "compatibility").
4. `models-plugin.ts`: new around `retry`, `band: 'resilience'`, `after: ['fallback']` (inside it, so each chain step retries
   first), contributed only when `settings.retry` is set. Per call: attempt n (0-based) on `ModelError` with `retryable`
   **and no part emitted yet** → delay = `retryAfterMillis ?? baseDelayMillis * 2 ** n`; if delay > `maxDelayMillis` fail
   now with the original error (the fallback chain moves on); else `Effect.sleep(Duration.millis(delay))` then retry, up to
   `retries`. Span attribute per retry `retry.attempt`, `retry.delay_ms`. Write it with `Stream.catch` recursion; do not use
   `Stream.retry` (it would replay a partial stream).
5. `scripted.ts`: `ScriptedTurn.retryAfterSeconds?: number`: `rate-limited` → `RateLimitError({ retryAfter: Duration.seconds(n) })`;
   `overloaded` → status 503 with header `{ 'retry-after': String(n) }`.
6. Tests `plugins/models/test/retry.test.ts` (`it.effect`, TestClock):
   1. turns `[{ fail: 'rate-limited', retryAfterSeconds: 3 }, { text: ['ok'] }]`, `retry: { retries: 2 }`: fork `collect`, wait on a
      `Deferred` completed from `onPrompt` (`Deferred.doneUnsafe(d, Effect.void)`) for the first call, `TestClock.adjust('2999 millis')`
      → still 1 call; `adjust('1 millis')` → join gives `ok`, 2 calls.
   2. same with `overloaded` + header → waits 3 s (proves the 503 path).
   3. `retryAfterSeconds: 120`, `maxDelayMillis: 30000` → fails at once with `reason 'rate-limited'`, `retryAfterMillis 120000`, 1 call.
   4. no `retry` setting → fails at once (today's behavior kept).
   5. `failAfterParts: 'rate-limited'` → no retry (partial stream).
   6. Live HTTP: extend `echoingProvider` with optional headers; a 429 with `retry-after: 2` → `error.retryAfterMillis === 2000`
      (no retry configured, no sleep).

### A6. Exposure (separate revision: `feat(runtime): models.catalog.refresh is admin-only`)
1. Add `'models.catalog.refresh'` to `adminOperations` in `packages/runtime/src/exposure.ts` with a one-line reason comment
   (it writes installation-wide data and fetches the network). `models.limits` joins `uiOperations` next to `models.list`.
2. Test (find the existing exposure test with `rg -l "exposureOf" packages/runtime/test`; else new `packages/runtime/test/exposure.test.ts`):
   `exposureOf(['@default', '@ui'])` excludes `models.catalog.refresh`, `exposureOf(['@admin'])` includes it. Who may call
   it: the local owner (in-process CLI) and `@admin` tokens; a `@default` token or a `drive`/`ui` paired device is refused.

### A7. Docs + SDK
1. `node --run sdk:gen`; check `git`-free: `jj diff --stat packages/sdk` shows only the new ops/fields.
2. `plugins/models/README.md`: operations list gains `models.limits`, `models.catalog.refresh`, `retry` setting, catalog
   precedence, provenance line "context windows and prices: models.dev (MIT), snapshot via `node --run models:snapshot`".

### A done
`pnpm exec vitest run plugins/models/test plugins/agent-loop/test/compaction.test.ts plugins/agent-loop/test/context-report.test.ts --run` → all pass;
`pnpm exec vitest related plugins/agent-loop/src/turn.ts --run` → pass; `node --run typecheck` 0 errors in your files;
`node --run lint:unused`; `pnpm exec oxlint <files>`; `pnpm exec oxfmt <files>`.

---

## Chunk B — advisor plugin (executor: DeepSeek Flash)

Touch only: new `plugins/advisor/**`, new `packages/runtime/src/advisor-builtin.ts`, one line in
`packages/runtime/src/builtins.ts` (after `handoffBuiltin(),` line 401) + `packages/runtime/package.json` dependency,
`pnpm-lock.yaml` (install), `plugins/members/src/policy.ts` + `plugins/members/test/policy.test.ts` (separate revision),
`packages/sdk/src/generated/operations.ts` (regenerated). Template to copy: `plugins/handoff` (package.json, exposures.ts,
`exposeTools(...)` + `whenLoaded`, plugin.ts:458) and `packages/runtime/src/handoff-builtin.ts`.

### B1. Package
`plugins/advisor/package.json` = handoff's with name `@maocode/advisor`, deps `@maocode/kernel`, `@maocode/mcp`,
`@maocode/models`, `@maocode/threads`, `effect`; devDeps `@maocode/budgets`, `@maocode/observability`, `@effect/vitest` as
the other plugins list them. Then `pnpm install --offline` in your workspace.

### B2. Contract (`plugins/advisor/src/contracts.ts`)
1. `AdvisorNotConfigured` (`Schema.TaggedError`, `{ message, hint }`).
2. `advisorAsk = defineOperation({ id: 'advisor.ask', kind: 'mutation', … })`. Description: `Ask a second model for a review or an opinion on the current step of a thread: it reads a bounded excerpt of the thread and the question, and answers in text. Spends tokens on the configured advisor model (budgets apply); runs only when the user or the agent turn asked.`
3. Input `{ threadId: String, question: String 1..4000, model: optionalKey(ModelId) }`. Output
   `{ advice: String, model: String, inputTokens: Count, outputTokens: Count, costMicros: Count, excerptMessages: Count }`.
   Error `Schema.Union([AdvisorNotConfigured, ModelError, ReadError])` (`ReadError` from `@maocode/threads/contracts`, the
   `messages.list` error; `ModelError` from `@maocode/models`). No mapError: those tags pass through unchanged.

### B3. Implementation (`plugins/advisor/src/plugin.ts`)
1. Options `{ model?: string, maxExcerptChars?: number (default 24_000), maxOutputTokens?: number (default 2_000) }`.
2. Run: `model = input.model ?? options.model`; none → `AdvisorNotConfigured` hint
   `Set plugins.builtin.advisor.config.model to a model id from mao models list, or pass model.`
3. `kernel.invoke(messagesList, { thread: input.threadId, order: 'desc' })` **as the caller** (no `withInvocation`): the members
   guard on `messages.list` then applies to the caller. Walk newest→oldest, render each message as `role: text` (text parts
   only, tool results summarized as `[tool <name>]`), stop before exceeding `maxExcerptChars`, reverse.
4. `kernel.stream(modelsInvoke, { model, system: <fixed reviewer prompt, 3 lines>, messages: [{ role: 'user', content: `${excerpt}\n\n---\nQuestion: ${question}` }], maxOutputTokens })`,
   `Stream.runCollect`, join `TextDelta`s, read the `Finish` for usage/cost. Span `advisor ask` with `model.id`, `excerpt.messages`.
5. Exposure `plugins/advisor/src/exposures.ts`: one `Tool` entry, `cli: { path: ['advisor', 'ask'], positional: [{ field: 'threadId', env: 'MAO_THREAD_ID' }, { field: 'question' }] }`,
   render `{advice|chomp}` + status `{model} · {inputTokens} in / {outputTokens} out`. One declaration = agent tool, MCP, `mao`, palette.

### B4. Built-in, off by default (`packages/runtime/src/advisor-builtin.ts`)
Copy `handoff-builtin.ts`: `id: 'advisor'`, `enabledByDefault: false` (it spends tokens; AGENTS writing-plugins 1),
`config: Schema.Struct({ model: optionalKey(NonEmptyString), maxExcerptChars: optionalKey(Int 1_000..200_000), maxOutputTokens: optionalKey(Int 1..32_000) })`,
`manifest: { requires: { plugins: ['threads'] }, capabilities: { operations: ['advisor.*'] } }`, lazy `load` import.
Add `advisorBuiltin(),` after `handoffBuiltin(),` in `builtins.ts:401`. **Do not** add `advisor.ask` to any exposure group:
a `@default` token or paired device cannot reach it; `@tools` (UI tokens) resolves it per generation.

### B5. Tests (`plugins/advisor/test/advisor.test.ts`, write first, show red)
Kernel: `threadsPlugin` (+ its sqlite layer as in `plugins/handoff/test/harness.ts`), `modelsPlugin()`,
`scriptedModels({ provider: 'scripted', models: ['advisor'], onPrompt, turns: [{ text: ['looks fine'], usage: {...} }] })`, `advisorPlugin({ model: 'scripted/advisor' })`.
1. Answers: a thread with 3 messages → `advice === 'looks fine'`, `excerptMessages === 3`, the prompt seen by `onPrompt` contains the question.
2. Bounded: 50 messages of 1 000 chars with `maxExcerptChars: 5_000` → prompt length < 5 000 + question + 500, newest message included, oldest not.
3. Not configured: `advisorPlugin({})` → fails `AdvisorNotConfigured`, scripted provider called 0 times.
4. Missing thread → fails with the threads `ReadError` tag (not remapped).
5. Budget-aware: add `budgetsPlugin({ budgets: [{ id: 'none', scope: 'installation', metric: 'calls', window: 'day', limit: 0 }] })`
   (shape: `plugins/budgets/test/budgets.test.ts:285`) → `advisor.ask` fails with the budget denial, provider called 0 times.
6. Exposed: `toolsExposed` lists `Tool:advisor.ask` with `cli.path ['advisor','ask']` (pattern `plugins/leftovers/test/leftovers.test.ts:142`).
7. Built-in off: in `packages/runtime/test/` (pattern `leftovers-builtin.test.ts`), a default local profile has no `advisor.ask`
   in `toolsExposed`; with `plugins.builtin.advisor.enabled: true` it has. If that profile setup is too heavy, keep only
   `exposureOf(['@default','@ui','@admin'])` excludes `advisor.ask` and report the other as unverified.

### B6. Authorization (separate revision: `feat(members): advisor.ask needs the steer right on its thread`)
1. `plugins/members/src/policy.ts` `defaultOperationRights`: add `'advisor.ask': 'steer'` next to `'threads.handoff'`
   (it spends money in the thread's name, like `agent.run`). The guard reads `threadId` from the input (`access.ts:182`).
2. `plugins/members/test/policy.test.ts`: `Policy.decide({ ...base, subject: 'ben' /* viewer */, operation: 'advisor.ask', right: 'steer' })` → not allowed;
   a member → allowed. Neighbours: assert `defaultOperationRights['agent.run'] === defaultOperationRights['advisor.ask']`.
3. Report: who may call `advisor.ask` = anyone with `steer` on the thread (member/owner/admin, never a viewer or a
   non-member; an agent acting for a viewer has the viewer's rights); not in `@default`/`@ui`/`@admin`.

### B7. Docs + SDK
`plugins/advisor/README.md` (what, off by default, config keys, who may call, budgets); `node --run sdk:gen`.

### B done
`pnpm exec vitest run plugins/advisor/test plugins/members/test/policy.test.ts --run` → pass; the runtime test from B5.7;
`node --run typecheck`; `node --run lint` (workspace cycles + knip caps include the new package); oxlint/oxfmt on your files.

---

## Traps
1. Machine is loaded: a 2 s timeout → rerun the file alone before calling it red.
2. `node --run x -- args` (a bare arg after the script name is dropped).
3. Finalizer order: if A3.7.1 shows `contextWindow` missing, flip `band` to `'innermost'` and say so (do not reorder plugins).
4. Snapshot import must stay dynamic: `rg -n "catalog-snapshot" plugins/models/src | rg -v "import\("` → only the generated file itself.
5. `sdk:gen` and B's lockfile change are the only shared-ish outputs: A and B both regenerate `operations.ts`; the lead
   regenerates once after landing both (say so in the report rather than hand-merging).
6. Chunk A's `ModelError.retryAfterMillis` is optional, so chunk B's error union is unaffected.
