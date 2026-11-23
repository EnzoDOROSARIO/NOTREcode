/**
 * Opt-in smoke test against the real Claude Code CLI. It spends the user's subscription, so it never runs under
 * vitest: set MAOCODE_SMOKE_CLAUDE=1 and run `node plugins/agent-runtimes/smoke.ts`. MAOCODE_SMOKE_WORKSPACE picks the
 * workspace (default: the current directory); MAOCODE_CLAUDE_BIN picks the binary (default: `claude` on PATH).
 */
import { NodeServices } from '@effect/platform-node'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { Kernel, definePlugin, type Plugin } from '@maocode/kernel'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ConfigProvider, Effect, FileSystem, Layer, Schema } from 'effect'
import { claudeCodeRuntime } from './src/index.ts'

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

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-smoke-claude-' })
  const workspace = process.env.MAOCODE_SMOKE_WORKSPACE ?? process.cwd()
  const binary = process.env.MAOCODE_CLAUDE_BIN
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(workspace), ShellJobs.layer))
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins,
      builtin({ id: 'agent-loop', description: 'Native agent loop.', enabledByDefault: true, config: NoConfig, plugins: () => [agentLoopPlugin()] }),
      builtin({ id: 'tools', description: 'File and shell tools.', enabledByDefault: true, config: NoConfig, plugins: () => [tools] }),
    ],
    plugins: [claudeCodeRuntime(binary === undefined ? {} : { binary })],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))
  yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'claude code smoke' })
    yield* kernel.invoke(messagesSend, {
      thread: thread.id,
      parts: [{ _tag: 'Text', text: 'Reply with exactly the word pong and use no tools.' }],
    })
    const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
    const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 })
    console.log(JSON.stringify({ runId: run.runId, state: run.state, thread: thread.id, text: textOf(page.messages) }, null, 2))
    if (run.state !== 'completed') process.exitCode = 1
  }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
})

if (process.env.MAOCODE_SMOKE_CLAUDE !== '1') {
  console.log('Skipped: set MAOCODE_SMOKE_CLAUDE=1 to run one real Claude Code turn (it spends your subscription).')
} else {
  Effect.runPromise(Effect.scoped(Effect.provide(main, NodeServices.layer))).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
