/**
 * Opt-in smoke test against a real CLI. It spends the user's subscription, so it never runs under vitest: set
 * MAOCODE_SMOKE_CLAUDE=1 for one Claude Code turn, or MAOCODE_SMOKE_CODEX=1 for one Codex turn, and run
 * `node plugins/agent-runtimes/test/smoke.ts`. MAOCODE_SMOKE_WORKSPACE picks the workspace (default: the current
 * directory); MAOCODE_CLAUDE_BIN / MAOCODE_CODEX_BIN pick the binary (default: `claude` / `codex` on PATH).
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { Kernel, contribute, definePlugin, type Plugin } from '@maocode/kernel'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Clock, Config, ConfigProvider, Console, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import { agentExternalRateLimits, claudeCodeRuntime, codexRuntime, type ExternalRateLimitWindow } from '../src/index.ts'

const NoConfig = Schema.Struct({})

const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const textOf = (messages: ReadonlyArray<{ readonly parts: ReadonlyArray<{ readonly _tag: string; readonly text?: string }> }>) =>
  messages
    .flatMap(message => message.parts)
    .flatMap(part => (part._tag === 'Text' && part.text !== undefined ? [part.text] : []))
    .join('\n')

/** One `rate_limit_event` the CLI printed, with the clock time it reached the seam (A4). */
interface RateLimitReading {
  readonly account: string | null
  readonly windows: ReadonlyArray<ExternalRateLimitWindow>
  readonly observedAt: number
}

/**
 * A4: Claude Code reports the account's binding rate-limit window on every turn. This stands where ai-accounts stands for
 * a real installation — the plugin that registers `agent.external.rateLimits` — so the smoke prints what reached the seam
 * and when, and the periodic check proves the real CLI reported it during the turn.
 */
const rateLimitRecorder = (readings: Ref.Ref<ReadonlyArray<RateLimitReading>>) =>
  definePlugin({
    id: 'smoke-rate-limits',
    version: '1.0.0',
    operations: [agentExternalRateLimits],
    setup: Effect.succeed([
      contribute(agentExternalRateLimits).impl({
        name: 'smoke-recorder',
        run: request =>
          Effect.as(
            Effect.gen(function* () {
              const observedAt = yield* Clock.currentTimeMillis
              yield* Ref.update(readings, entries => [...entries, { account: request.account, windows: request.windows, observedAt }])
            }),
            {},
          ),
      }),
    ]),
  })

const main = (agent: 'claude-code' | 'codex') =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: `maocode-smoke-${agent}-` })
    const workspace = yield* Config.String('MAOCODE_SMOKE_WORKSPACE').pipe(Config.withDefault((yield* Path.Path).resolve('.')))
    const binary = Option.getOrUndefined(yield* Config.option(Config.String(agent === 'codex' ? 'MAOCODE_CODEX_BIN' : 'MAOCODE_CLAUDE_BIN')))
    const readings = yield* Ref.make<ReadonlyArray<RateLimitReading>>([])
    const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(workspace), ShellJobs.layer))
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: [
        ...builtinPlugins,
        builtin({ id: 'agent-loop', description: 'Native agent loop.', enabledByDefault: true, config: NoConfig, plugins: () => [agentLoopPlugin()] }),
        builtin({ id: 'tools', description: 'File and shell tools.', enabledByDefault: true, config: NoConfig, plugins: () => [tools] }),
      ],
      plugins:
        agent === 'codex'
          ? [codexRuntime(binary === undefined ? {} : { binary })]
          : [claudeCodeRuntime(binary === undefined ? {} : { binary }), rateLimitRecorder(readings)],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))
    const startedAt = yield* Clock.currentTimeMillis
    yield* Effect.gen(function* () {
      const kernel = yield* Kernel
      const thread = yield* kernel.invoke(threadsCreate, { title: `${agent} smoke` })
      yield* kernel.invoke(messagesSend, {
        thread: thread.id,
        parts: [{ _tag: 'Text', text: 'Reply with exactly the word pong and use no tools.' }],
      })
      const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent, wait: true })
      const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 })
      yield* Console.log(
        JSON.stringify(
          { agent, runId: run.runId, state: run.state, thread: thread.id, text: textOf(page.messages), startedAt, rateLimits: yield* Ref.get(readings) },
          null,
          2,
        ),
      )
      if (run.state !== 'completed') return yield* Effect.die(new Error(`the smoke run ended ${run.state}, not completed`))
    }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
  })

/** The one opt-in each turn needs, and whether it is set. */
const optedIn = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(''),
    Effect.map(value => value === '1'),
  )

Effect.gen(function* () {
  const claude = yield* optedIn('MAOCODE_SMOKE_CLAUDE')
  const codex = yield* optedIn('MAOCODE_SMOKE_CODEX')
  if (!claude && !codex) {
    yield* Console.log('Skipped: set MAOCODE_SMOKE_CLAUDE=1 to run one real Claude Code turn (it spends your subscription).')
    yield* Console.log('Skipped: set MAOCODE_SMOKE_CODEX=1 to run one real Codex turn (it spends your subscription).')
    return
  }
  if (claude) yield* main('claude-code')
  if (codex) yield* main('codex')
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
