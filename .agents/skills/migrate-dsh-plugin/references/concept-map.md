# DSH / Cordis / dshx → notrecode: expanded mapping

Evidence paths are relative to the two checkouts:

- DSH plugins: `~/dev/dshfiles/plugins/@dshfiles/<name>/` (abbreviated `dsh:<name>/…` below).
- notrecode: this repository (abbreviated `notre:…`).

The four plugins read for this map: `prompt-stash` (Host API + storage + settings + client),
`turn-summary` (Host projection + settings + React client), `btw` (client machine + `sessions.fork` ports),
`goal-tool` (native fork + tools + config), plus `agent-telemetry` (Cordis event interceptors) and `schedule`
(native client fork). dshx's own docs are `~/dev/dshfiles/tooling/dshx/docs/guides/{host,settings,api,client}.md`.

## 1. Plugin host

dshx (`dsh:prompt-stash/src/host.ts`):

```ts
export default DshxPlugin.make({
  name: '@dshfiles/prompt-stash',
  inject: ['storageDomain'],
  settings: [promptStashSettings],
  layer: Layer.mergeAll(
    PromptStash.layer.pipe(Layer.provide(StorageDomain.layer)),
    PromptHistoryService.layer.pipe(Layer.provide(Layer.merge(HostApis.layer, Settings.layer(promptStashSettings)))),
  ),
  apis: [Api.bind(promptStashApi, { state: …, save: …, remove: …, history: … })],
})
```

notrecode (`notre:plugins/prompt-stash/src/plugin.ts`):

```ts
export const promptStashPlugin = (options: PromptStashOptions = {}) =>
  definePlugin({
    id: 'prompt-stash',
    version: '0.1.0',
    operations: [promptsList, promptsSave, promptsRemove],
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(PromptStashOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'prompt-stash', migrations })
      const library = yield* makeLibrary({ sql, bounds: … })
      return [contribute(promptsList).impl({ name: 'sqlite', strength: 'default', run: input => library.list(input) }), …]
    }),
  })
```

| dshx host field                | notrecode                                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                         | `definePlugin({ id })`                                                                                                                                                               |
| `inject: ['storageDomain']`    | a `setup` requirement (`SqlClient`), provided once by the entry point; a Cordis service that is really infrastructure (secrets, usage store) becomes a `Context.Service` requirement |
| `settings: [...]`              | `Schema.Struct` options decoded in `setup`; runtime config via `builtin({ config })`                                                                                                 |
| `layer`                        | the plugin's `setup` effect; resources acquired in the generation `Scope`                                                                                                            |
| `apis: [Api.bind(...)]`        | operations contributed in `setup` (the API methods become `query`/`mutation` operations)                                                                                             |
| `tools`, `commands`, `prompts` | operations; prompt/context contributions target `agent.context`/`instructions.resolve`                                                                                               |
| `setup(ctx)`                   | `setup` (same name, different ownership: no ctx, contributions are returned)                                                                                                         |

`dsh:goal-tool/src/native/index.ts` shows the native form: `export const name`, `export const inject = ['agents','goals','tools','systemPrompt']`, `export const Config = z.object({ blockedAfterConsecutiveRounds: z.number().min(1).default(3) })`, `export const apply`. In notrecode the same config is an Effect Schema (`PromptStashOptions`) and the `inject` list becomes operation contracts plus `setup` requirements.

## 2. Services and state

`dsh:prompt-stash/src/store.ts`:

```ts
export const promptStashDomain = defineDomain({
  name: 'prompt_stash', version: 1,
  tables: { prompts: { valueSchema: zodSchemaFromEffect(promptSchema), __key: 'prompts' }, drafts: … },
})
export class PromptStash extends Context.Service<PromptStash, { snapshot; save; remove }>()('@dshfiles/prompt-stash/PromptStash') {
  static readonly layer = Layer.effect(PromptStash, Effect.gen(function* () {
    const domain = yield* (yield* StorageDomain).open(promptStashDomain)
    const prompts = domain.table('prompts')
    const stored = yield* prompts.entries
    const state = yield* Ref.make({ revision: Math.max(now, …stored.map(([, p]) => p.updatedAt)), records: new Map(stored) })
    …
  }))
}
```

notrecode (`notre:plugins/prompt-stash/src/store.ts`, `library.ts`):

1. The domain table becomes `prompt_stash_prompts` + `prompt_stash_library` in a `Migration[]` passed to
   `migrate({ plugin: 'prompt-stash', migrations })`.
2. The row schema is the contract Schema (decode stored rows through `SavedPrompt`); a hand-edited row cannot enter the
   domain.
3. The service is not exposed: the `Ref<State>` and the write `Semaphore` live in `makeLibrary`'s setup effect, and
   operations call `list`/`save`/`remove`. Nothing else can hold or mutate the library.
4. `domain.withWriteLock` becomes one `Semaphore` permit, and `prompts.put`/`prompts.delete` become statements in one
   `sql.withTransaction`.
5. `StorageDomainWriteFailed` is caught and logged by the upstream store; notrecode maps storage failures to
   `PromptStorageFailure` with a recovery hint, so the caller knows nothing was written.

Cross-generation state: if a feed must survive a plugin reload, key a module-level `WeakMap` by the shared service — see
`notre:plugins/threads/src/plugin.ts` (`new WeakMap<SqlClient.SqlClient, Live>()`). A `Ref` created in `setup` is per
generation, which is what the prompt library wants (it re-reads the table).

## 3. Events, interceptors and hooks

Cordis (`dsh:agent-telemetry/src/host.ts`):

```ts
host.ctx.on('session/created', session => coordinator.onCreated(session))
host.ctx.on('session/event', (session, event) => coordinator.onEvent(session, event))
host.ctx.on('tools/execute', (exec, next) => coordinator.runTool(exec, next))
host.ctx.on('llm/stream', (options, next) => coordinator.interceptLlm(options, next))
```

In notrecode there is no event bus: the kernel knows operations and their contribution phases.

| dshx hook (`host.md`) | DSH point                | notrecode target                                                                                            |
| --------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `promptAdmission`     | `agent/pre-step`         | `prepare`/`admit` on `agent.context` (prompt assembly) or `agent.run`                                       |
| `request`             | `agent/request`          | `prepare` on `models.invoke` (`policy` band): provider/model/effort/max-tokens patch                        |
| `systemPrompt`        | `system-prompt/assemble` | `finalize` on `agent.context`, or `prepare` on `instructions.resolve`                                       |
| `retry`               | `agent/request-error`    | `around` on `models.invoke` (`resilience` band, `Schedule`)                                                 |
| `permission`          | `approval/request`       | `admit` on the tool operation: `Verdict.ask`/`allow`; a parked run uses `ApprovalRequired` + `runs.approve` |
| `toolBefore`          | `tools/pre-execute`      | `admit` on the specific tool operation (`fs.write`, `shell.run`, …), matched by operation id/`matchKey`     |
| `toolAfter`           | `tools/post-execute`     | `finalize` (rewrite the result) or `observe` (record it) on that operation                                  |
| `shellEnv`            | `shellEnv.register`      | `prepare` on `shell.run` input, or a `prepare`/`around` contribution adding env                             |
| `http`                | `connection/request`     | an `effect/http` route in a server/transport plugin; it may invoke operations, it is not a contribution     |

Telemetry (`dsh:agent-telemetry` builds spans in a synchronous coordinator interceptor): in NOTREcode, wrap the unit of
work with `Effect.fn` + `Effect.withSpan('agent turn', { attributes: … })` or use a `contributeEach`/`observe`
contribution when one span per operation is wanted. `notre:plugins/observability/src/tracing.ts` is the reference.

A Cordis waterfall listener that does not call `next()` silently vetoes everything after it. notrecode makes stopping
explicit: `Verdict.deny/ask` from `admit`, or return a result from `around`.

## 4. Tools (`defineTool`) and APIs (`defineApi`)

dshx tool (`~/dev/dshfiles/tooling/dshx/docs/guides/host.md`):

```ts
const statusTool = defineTool({
  name: 'plugin_status',
  description: 'Return plugin status.',
  parameters: {},
  output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  async execute() {
    return 'ready'
  },
})
```

Goal tool (native, `dsh:goal-tool/src/native/index.ts`) also uses `defineTool` with `parameters`/`output` JSON-Schema
plus a Schemastery `Config` for `blockedAfterConsecutiveRounds`.

notrecode: an operation is the tool. `notre:plugins/agent-loop/src/tools.ts`:

```ts
export const toolNameOf = (operationId: string) => operationId.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
const parametersOf = (operation: AnyOperation) => … Schema.toJsonSchemaDocument(operation.input) …
// streaming operations are never offered; two ids mapping to one tool name is a failure
```

So: `prompts.save` → tool `prompts_save`, parameters from the input Schema, description from the operation. A
`method({ tool: { name, render } })` renderer becomes the UI's job (Foldkit Bundle); the tool result is the schema-encoded
output. Reads are `query`; writes say "Runs only when the user asked" in the description (AGENTS rule).

dshx API (`dsh:prompt-stash/src/library-api.ts`):

```ts
export const promptStashApi = defineApi({
  id: 'prompt-stash', version: 1, owner: '@dshfiles/prompt-stash',
  methods: {
    state: method({ input: Schema.Void, output: promptStashStateSchema, tool: { name: 'prompt_stash_state', readOnly: true } }),
    save: method({ input: …, output: promptStashMutationSchema }),
    remove: method({ input: …, output: promptStashMutationSchema }),
    history: method({ … tool: { name: 'prompt_history_search', readOnly: true, render } }),
  },
})
```

notrecode keeps no separate API channel: `state`/`save`/`remove` are `prompts.list`/`prompts.save`/`prompts.remove` with
Schema contracts, invoked by the CLI, the transport, the web UI and agents through the same kernel. `invokeEncoded` is the
wire boundary: it decodes the input and encodes the error union, which is why the contracts must be JSON-encodable.

`history` is the exception: it reads another plugin's derived index (`@dshfiles/session-search`). In notrecode that would
be a query the search/index plugin owns; do not store a second copy in the ported plugin.

## 5. Settings

dshx (`dsh:prompt-stash/src/settings.ts`):

```ts
export const promptStashSettings = defineSettings({
  namespace: 'dshfiles-prompt-stash',
  schema: Schema.object({
    promptHistory: Schema.boolean().default(true).description('…'),
    historyRetention: Schema.natural().min(100).max(50_000).default(5_000).description('…'),
    historyMaxChars: Schema.natural().min(200).max(65_536).default(8_000).description('…'),
  }),
  applies: 'live',
})
```

notrecode (`notre:plugins/prompt-stash/src/plugin.ts`):

```ts
export const PromptStashOptions = Schema.Struct({
  maxPrompts: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))),
  maxLibraryCharacters: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 10_000_000 }))),
})
// setup: const settings = yield* Schema.decodeUnknownEffect(PromptStashOptions)(options)
```

Rules:

1. One Schema, decoded at `setup`; defaults live in the plugin (bounds fall back to the ported `50` / `450 000`).
2. A settings namespace that must be user-editable in an installation is exposed by the runtime entry:
   `builtin({ id, description, enabledByDefault, config: PromptStashOptions, plugins: config => [promptStashPlugin(config)] })`
   (`notre:packages/runtime/src/builtins.ts`), i.e. `plugins.builtin.<id>.config`.
3. `applies: 'live'` becomes "reload the plugin"; dshx's live settings provider has no notrecode equivalent yet.
4. `.role('secret')` fields become `secret:ALIAS` references resolved server-side by `Secrets`; never a config value.
5. `Schemastery` (`natural()`, `.description()`, `.default()`, `.step()`) does not exist in Effect Schema: use
   `Schema.Int`, `Schema.isBetween`, `Schema.optionalKey`, and put prose in the field comments.

## 6. Spans and logs

dshx/DSH telemetry uses official span APIs through `DshxPlugin.worker` and a coordinator
(`dsh:agent-telemetry/src/host.ts`, `createCoordinator`). notrecode:

1. `Effect.fn('prompt-stash save')(function* …)` and `Effect.withSpan('storage migrate', { attributes: { plugin } })`
   for units inside the plugin.
2. `contributeEach`/`observe` or `around` when the span belongs to every call of an operation, with decisions recorded
   on the span (`planHash`, guard verdicts — `notre:plugins/observability/src/tracing.ts`).
3. Attributes: identities and counts only (`plugin`, `row_count`, `status`), never prompt text.

Logging: `ctx.logger('agent-telemetry')` → `Effect.logWarning`/`Effect.logError` with `Effect.annotateCurrentSpan`.

## 7. Client UI

| dshx pattern                                                                                                                                                                                       | notrecode                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `defineClient({ slots: [defineSlot('conversation.chat.turnTail', { component })] })` (`dsh:turn-summary/src/client-entry.tsx`)                                                                     | a Foldkit `Bundle` composed by the shell (`notre:apps/web/src/web/main.ts`: `Bundle.compose(…).pipe(Bundle.withChild('…', View, { onOut }))`)                            |
| Slot props (`turn.data.source(...)`, `openFile`)                                                                                                                                                   | the Bundle's own Model/Message: invoke operations through `KernelClient`, subscribe with `Subscription`, act with `Command` (`notre:apps/web/src/web/views/*.ts`)        |
| `defineLocale` (React i18n)                                                                                                                                                                        | Bundle copy constants; no locale registry yet                                                                                                                            |
| Command palette entry (`@dshfiles/command-palette`)                                                                                                                                                | operations are listed by the shell; a Bundle exposes its own commands                                                                                                    |
| xstate side-chat machine (`dsh:btw/src/side-chat-machine.ts`, ports `fork/configure/retain/openPanel/archive`)                                                                                     | XState v6 inside the Bundle (same machine shape), ports become kernel operations; `sessions.fork` has no notrecode operation yet — add `threads.fork` before porting btw |
| Conversation Definition / session projection (`dsh:turn-summary/src/turn-marks-projection.ts`: `ctx.inject(['sessionProjections'], scoped => scoped.effect(() => registry.register(definition)))`) | a query operation that folds stored messages/turn data on read (`agent.context`-style query), or a subscription when live; no projection registry                        |
| `useApiQuery` + `useMutation` (React Query)                                                                                                                                                        | `Subscription`/`Command` reading kernel operations; mutations return their new snapshot                                                                                  |
| `phone-access`/PWA UI                                                                                                                                                                              | the same shell rule: 390 px width, 44 px targets, keyboard-only use                                                                                                      |

Screenshots and READMEs in dshfiles describe the intended behavior; port the behavior, not the layout.

## 8. Composition, forks, build

1. **`cordis.patch.yml`** (`dsh:prompt-stash/cordis.patch.yml`: `- insert: [{ id: dshfiles-prompt-stash, name: '@dshfiles/prompt-stash' }]`;
   `dsh:goal-tool/cordis.patch.yml` disables the native row and inserts the fork) → notrecode composition is data:
   `builtins` entries (`enabledByDefault`, `config`) or plugin files in a watched directory. There is no per-file
   precedence and no "disable row" semantics; order is declared by bands.
2. **Native forks** (`goal-tool` replaces `@deepseek-ai/dsh-tool-goal` for one authority rule; `schedule` forks
   `@deepseek-ai/dsh-client-ui-schedule` for a catalog revision gate) exist because the Host had no seam. Port only the
   delta onto a notrecode operation or phase; if notrecode lacks the seam, add the operation and update `plans/`. Never copy
   `src/native` into notrecode.
3. **`dshx.config.ts` + `dist/` + `dshx.features.json`** → one TypeScript package with `exports` `"."` and `"./contracts"`;
   Node 24 runs the `.ts` sources, vitest runs the tests, and the entry point provides platform layers. There is no dshx
   step and no declaration build in this repo (tsrs typechecks).
4. **`native-fork.json` / pin files** → provenance note in the migrated README: upstream package, version (and commit if
   known), license, and the delta.
