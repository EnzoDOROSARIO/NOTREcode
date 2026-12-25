import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@notrecode/agent-loop'
import { claudeCodeRuntime, codexRuntime } from '@notrecode/agent-runtimes'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsWatch } from '@notrecode/runs'
import { builtin, local, type RuntimeServices } from '@notrecode/runtime'
import { messagesList, messagesSend, type Message, threadsCreate } from '@notrecode/threads/contracts'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, type Scope, Stream } from 'effect'
import { threadSettings } from '../../agent-runtimes/test/thread-settings.ts'
import { handoffPlugin, type HandoffOptions } from '../src/index.ts'
import { RunStates } from '@notrecode/runs/contracts'

const NoConfig = Schema.Struct({})

const alice = human('alice', { correlationId: 'test' })

/** Which agent a model request is for: each scripted agent's system prompt names it. */
export const agentOfRequest = (request: ModelRequest) => /You are agent ([a-z-]+)\./u.exec(request.system ?? '')?.[1] ?? 'summarizer'

export const lastUserText = (request: ModelRequest) => {
  const last = request.messages.findLast(message => message.role === 'user')
  return last?.role === 'user' ? last.content : ''
}

/** Provides a plugin's setup with services the runtime does not own (the CLI runtimes need a process spawner). */
const withServices = <R, Provided>(plugin: Plugin<R>, services: Layer.Layer<Provided>): Plugin<Exclude<R, Provided>> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const fixtureWorkspace = (root: string) =>
  definePlugin({
    id: 'fixture-workspace',
    version: '1.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'fixture-root', strength: 'default', run: () => Effect.succeed({ root }) })]),
  })

export interface SessionInput {
  readonly home: string
  /** Every model call goes through this script (native agents and the summarizer). */
  readonly script: (request: ModelRequest) => ScriptedTurn
  readonly handoff?: HandoffOptions
  /** The fake Claude Code and Codex CLIs (`plugins/agent-runtimes/test/fixtures/fake-cli.mjs`), run in `workspace`. */
  readonly external?: { readonly fakeCli: string; readonly workspace: string; readonly quotaResume?: boolean }
  /** Runs beside the distribution, in place of the entries `without` names. */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  readonly without?: ReadonlyArray<string>
  /** No model for new threads: a turn nothing picked a model for is refused. */
  readonly unrouted?: boolean
}

/**
 * One process lifetime on `home`: the local runtime with a scripted model, two native agents (`default`, `reviewer`),
 * optionally the external runtimes on the fake CLI, and the handoff plugin under test.
 */
export const session = <A, E>(input: SessionInput, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const fake = (extra: ReadonlyArray<string>) => ({
    binary: process.execPath,
    args: [input.external?.fakeCli ?? '', ...extra],
    quotaResume: input.external?.quotaResume ?? false,
  })
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: [input.script], repeat: true, models: ['default', 'other'] })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        agentLoopPlugin({
          ...(input.unrouted === true ? {} : { defaultModel: 'scripted/default' }),
          agents: [
            { id: 'default', systemPrompt: 'You are agent default.', tools: [] },
            { id: 'reviewer', model: 'scripted/default', systemPrompt: 'You are agent reviewer.', tools: [] },
          ],
        }),
      ],
    }),
  ]
  const external: ReadonlyArray<Plugin<RuntimeServices>> =
    input.external === undefined
      ? []
      : [
          fixtureWorkspace(input.external.workspace),
          withServices(claudeCodeRuntime(fake([])), NodeServices.layer),
          withServices(codexRuntime(fake(['--fake-codex'])), NodeServices.layer),
        ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: distribution => [...distribution.filter(entry => entry.id !== 'handoff' && input.without?.includes(entry.id) !== true), ...extra],
    plugins: [threadSettings(), ...external, handoffPlugin(input.handoff), ...(input.plugins ?? [])],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: input.home } })))
  return use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

/** A fresh installation home (and workspace) under a scoped temp directory. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-handoff-' })
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })

  return {
    home: path.join(root, 'home'),
    workspace,
    fakeCli: yield* path.fromFileUrl(new URL('../../agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url)),
  }
}).pipe(Effect.provide(NodeServices.layer))

/** The installation asks for nothing: written before the runtime starts, because this session runs without the settings plugin. */
export const fullAccess = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
  }).pipe(Effect.provide(NodeServices.layer))

export const threadWith = (kernel: KernelShape, text: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the login bug' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread
  })

export const messagesOf = (kernel: KernelShape, thread: string): Effect.Effect<ReadonlyArray<Message>, unknown> =>
  Effect.map(kernel.invoke(messagesList, { thread, limit: 500 }), page => page.messages)

export const textsOf = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

/** Waits on the run's own journal until it settles (no polling, no sleep). */
export const settled = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
    Stream.runHead,
  )
