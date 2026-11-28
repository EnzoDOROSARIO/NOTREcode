import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { contribute, CurrentInvocation, definePlugin, type Kernel, type Plugin } from '@maocode/kernel'
import { builtin, builtinPlugins, local, type Runtime, type RuntimeServices } from '@maocode/runtime'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { claudeCodeRuntime, codexRuntime, copilotRuntime, opencodeRuntime, vibeRuntime } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/** Provides a plugin's spawner from the test entry point, as the real CLI does at boot. */
const withSpawner = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** Like a per-thread workspace plugin: the thread's directory only when the call carries the thread in its scope. */
const fixtureWorkspace = (options: { readonly root: string; readonly withoutThread: string }) =>
  definePlugin({
    id: 'fixture-workspace',
    version: '1.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([
      contribute(workspaceRoot).impl({
        name: 'fixture-root',
        strength: 'default',
        run: () =>
          Effect.map(Effect.service(CurrentInvocation), invocation => ({ root: invocation.scope.thread === undefined ? options.withoutThread : options.root })),
      }),
    ]),
  })

const agentLoop = builtin({
  id: 'agent-loop',
  description: 'Native agent loop operations; no model is called in these tests.',
  enabledByDefault: true,
  config: NoConfig,
  plugins: () => [agentLoopPlugin()],
})

/** A fresh installation home and workspace directory. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-agent-runtimes-' })
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  return {
    home,
    workspace,
    fakeCli: yield* path.fromFileUrl(new URL('./fixtures/fake-cli.mjs', import.meta.url)),
    fakeCopilot: yield* path.fromFileUrl(new URL('./fixtures/fake-copilot.mjs', import.meta.url)),
    fakeOpencode: yield* path.fromFileUrl(new URL('./fixtures/fake-opencode.mjs', import.meta.url)),
    fakeVibe: yield* path.fromFileUrl(new URL('./fixtures/fake-vibe.mjs', import.meta.url)),
  }
})

export type RuntimeMode =
  | 'claude'
  | 'claude-fresh'
  | 'codex'
  | 'both'
  | 'hang'
  | 'hang-with-codex'
  | 'opencode'
  | 'opencode-hang'
  | 'copilot'
  | 'copilot-hang'
  | 'vibe'
  | 'vibe-hang'

export interface SessionOptions {
  readonly home: string
  readonly workspace: string
  readonly fakeCli: string
  readonly fakeCopilot: string
  readonly fakeOpencode: string
  readonly fakeVibe: string
  readonly mode: RuntimeMode
  readonly vibeAuth?: 'cli' | 'oidc'
  /** Extra plugins next to the runtimes (an account router, …). */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
}

/**
 * One process lifetime on `home`: the local runtime profile with the built-ins, the native agent-loop operations (for
 * `agents.list`/`agent.interrupt`), a workspace root and the external runtimes pointed at the fake CLI.
 */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Runtime | NodeServices.NodeServices>) => {
  const fake = (extra: ReadonlyArray<string>) => ({
    binary: process.execPath,
    args: [options.fakeCli, ...extra],
  })
  const runtimes: Array<Plugin<RuntimeServices>> = []
  const hangs = options.mode === 'hang' || options.mode === 'hang-with-codex'
  if (options.mode === 'claude' || options.mode === 'claude-fresh' || options.mode === 'both' || hangs) {
    const base = fake(hangs ? ['--fake-hang'] : [])
    const claudeOptions = options.mode === 'claude-fresh' ? { ...base, resume: false } : base
    runtimes.push(withSpawner(claudeCodeRuntime(claudeOptions), NodeServices.layer))
  }
  if (options.mode === 'codex' || options.mode === 'both' || options.mode === 'hang-with-codex')
    runtimes.push(withSpawner(codexRuntime(fake(['--fake-codex'])), NodeServices.layer))
  if (options.mode === 'opencode' || options.mode === 'opencode-hang') {
    const opencode = { binary: process.execPath, args: [options.fakeOpencode, ...(options.mode === 'opencode-hang' ? ['--fake-hang'] : [])] }
    runtimes.push(withSpawner(opencodeRuntime(opencode), NodeServices.layer))
  }
  if (options.mode === 'copilot' || options.mode === 'copilot-hang') {
    const copilot = { binary: process.execPath, args: [options.fakeCopilot, ...(options.mode === 'copilot-hang' ? ['--fake-hang'] : [])] }
    runtimes.push(withSpawner(copilotRuntime(copilot), NodeServices.layer))
  }
  if (options.mode === 'vibe' || options.mode === 'vibe-hang') {
    const vibe = { binary: process.execPath, args: [options.fakeVibe, ...(options.mode === 'vibe-hang' ? ['--fake-hang'] : [])] }
    runtimes.push(withSpawner(vibeRuntime({ ...vibe, auth: options.vibeAuth ?? 'cli' }), NodeServices.layer))
  }
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins, agentLoop],
    plugins: [fixtureWorkspace({ root: options.workspace, withoutThread: options.home }), ...runtimes, ...(options.plugins ?? [])],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}
