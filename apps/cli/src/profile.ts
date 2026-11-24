import { AgentLoopSettings, agentLoopPlugin } from '@maocode/agent-loop'
import { definePlugin, type Plugin } from '@maocode/kernel'
import { instructionsPlugin } from '@maocode/instructions'
import { memoryPlugin } from '@maocode/memory'
import {
  anthropicProvider,
  deepseekProvider,
  ModelsConfig,
  modelsPlugin,
  ModelsSettings,
  openAiCompatibleProvider,
  openAiProvider,
  openRouterProvider,
  scriptedModels,
  type ScriptedStep,
} from '@maocode/models'
import { CodeIntelSettings } from '@maocode/code-intel/contracts'
import { withConfigBuiltin } from '@maocode/config/builtin'
import { builtin, builtinPlugins, local, RuntimeConfig, server, type BuiltinPlugin, type RuntimeServices } from '@maocode/runtime'
import { approvalsPlugin, ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { approvalOperations, shellMutations } from '@maocode/tools-core/contracts'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { WatchtowerOptions, WeeklyOptions } from '@maocode/watchtower/options'
import { watchtowerOperations } from '@maocode/watchtower/contracts'
import { Effect, type FileSystem, Layer, type Path, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import { FetchHttpClient } from 'effect/http'
import type { HttpClient } from 'effect/http/HttpClient'
import type { ChildProcessSpawner } from 'effect/process'
import { contextEnvPlugin } from './context-env.ts'

/** Optional capabilities, each a built-in entry the CLI can turn on. Runs/threads/usage/decisions always come from the runtime. */
export const capabilities = [
  'models',
  'tools',
  'instructions',
  'memory',
  'workspace',
  'checkpoints',
  'processes',
  'code-intel',
  'agent-loop',
  'config',
  'watchtower',
] as const
export type Capability = (typeof capabilities)[number]

const NoConfig = Schema.Struct({})

/** Bun's `node:sqlite` refuses the option the Node driver always passes, so a Bun runtime gets the bun:sqlite driver. */
const bunSqlite = (filename: string) =>
  Layer.unwrap(Effect.promise(() => import('@maocode/storage-sqlite/bun')).pipe(Effect.map(module => module.bun({ filename }))))

// Bun defines its `Bun` global in `bun run` and in a compiled binary alike; Node never does.
const platformSqlite: ((filename: string) => Layer.Layer<SqlClient.SqlClient, unknown>) | undefined = 'Bun' in globalThis ? bunSqlite : undefined

/** The platform services the entry point provides once (`NodeServices.layer`); plugins that spawn or read files need them. */
export type PlatformServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

/**
 * Provides a plugin's setup with services the runtime does not own (tools-core needs a `Workspace` and the shell job
 * table). The layer builds in the plugin's generation scope, so what it acquires closes with the generation.
 */
const withSetupServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** Starting or stopping a long-running process is a command like `shell.run`: only `full-auto` lets an agent do it unasked. */
const commandOperations = [...shellMutations.map(operation => operation.id), 'processes.start', 'processes.stop', 'processes.restart']

/**
 * The default approval policy, with its default mode read from the installation's `approvals.mode` (a project may
 * tighten it). The tools plugin itself stays policy-free, so a different policy can replace this entry.
 */
const configApprovals = definePlugin({
  id: 'approvals',
  version: '1.0.0',
  operations: approvalOperations,
  setup: Effect.gen(function* () {
    const config = yield* RuntimeConfig
    return yield* approvalsPlugin({ defaultMode: config.approvals.mode, commands: commandOperations }).setup
  }),
})

const knownProviders = new Set<string>(['anthropic', 'openai', 'deepseek', 'openrouter'])

/** Provider plugins for the configured accounts; an unknown provider gets a chat-completions client when it names a base URL. */
const providerPlugins = (settings: ModelsSettings): ReadonlyArray<Plugin<never>> => {
  const accounts = settings.accounts ?? []
  const custom = accounts.filter(account => !knownProviders.has(account.provider))
  const providers = [
    anthropicProvider(),
    openAiProvider(),
    deepseekProvider(),
    openRouterProvider(),
    ...custom.map(account =>
      openAiCompatibleProvider({
        id: account.provider,
        baseUrl: account.baseUrl ?? 'http://127.0.0.1:11434/v1',
        catalog: [],
      }),
    ),
  ]
  // Every provider talks HTTP; the client layer lives and dies with the plugin's generation.
  return providers.map(provider => withSetupServices<never, HttpClient>(provider, FetchHttpClient.layer))
}

interface EntryOptions {
  readonly enabled: boolean
  readonly platform: Layer.Layer<PlatformServices>
  readonly project: string
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** `mao chat new --workspace`: provision each new thread's JJ workspace in `threads.create`. */
  readonly autoWorkspace: boolean
}

const modelsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'models',
    description: 'Language-model access and provider plugins; accounts come from plugins.builtin.models.config.accounts.',
    enabledByDefault: options.enabled,
    config: ModelsSettings,
    plugins: config => [
      // The runtime decoded this config with ModelsSettings before calling us, so it is already validated.
      withSetupServices(modelsPlugin(), Layer.succeed(ModelsConfig, config)),
      ...providerPlugins(config),
      ...(options.scriptedTurns === undefined ? [] : [scriptedModels({ turns: options.scriptedTurns })]),
    ],
  })

const toolsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'tools',
    description: 'File and shell tools, scoped to the project (or the thread workspace when workspace-jj records one).',
    enabledByDefault: options.enabled,
    config: NoConfig,
    plugins: () => [
      withSetupServices<never, Workspace | ShellJobs | PlatformServices>(
        toolsCorePlugin(),
        Layer.mergeAll(Workspace.layer(options.project), ShellJobs.layer, options.platform),
      ),
      configApprovals,
      contextEnvPlugin({ project: options.project }),
    ],
  })

const instructionsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'instructions',
    description: 'AGENTS.md, CLAUDE.md and rule discovery for the project.',
    enabledByDefault: options.enabled,
    config: NoConfig,
    plugins: () => [instructionsPlugin()],
  })

const memoryEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'memory',
    description: 'Durable notes, ranked search and prompt-ready digests.',
    enabledByDefault: options.enabled,
    config: NoConfig,
    plugins: () => [memoryPlugin()],
  })

const workspaceEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'workspace',
    description: 'One JJ workspace per thread; file and shell tools resolve inside it.',
    enabledByDefault: options.enabled,
    config: NoConfig,
    plugins: () => [
      withSetupServices<SqlClient.SqlClient, PlatformServices>(
        workspaceJjPlugin(options.autoWorkspace ? { autoWorkspace: { projectRoot: options.project } } : {}),
        options.platform,
      ),
    ],
  })

const CheckpointsConfig = Schema.Struct({
  /** `false` keeps manual `checkpoints.create` and skips the automatic checkpoint at every turn start. */
  eachTurn: Schema.optionalKey(Schema.Boolean),
})

/** After runs, threads (runtime) and workspace-jj (above): its turn seam wraps `runs.start`, its rewind reads the JJ workspace. */
const checkpointsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'checkpoints',
    description: 'A checkpoint at every agent turn start; rewind files and conversation together.',
    enabledByDefault: options.enabled,
    config: CheckpointsConfig,
    load: async config => {
      const { checkpointsPlugin } = await import('@maocode/checkpoints')
      return [withSetupServices<SqlClient.SqlClient, PlatformServices>(checkpointsPlugin(config), options.platform)]
    },
  })

const ProcessesConfig = Schema.Struct({
  requestTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 120_000 }))),
  spawnTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 120_000 }))),
  followPollMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 10_000 }))),
})

const processesEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'processes',
    description: 'Long-running processes (dev servers, watchers) under a detached supervisor that survives restarts.',
    enabledByDefault: options.enabled,
    config: ProcessesConfig,
    load: async config => {
      const { processesPlugin } = await import('@maocode/processes')
      const { processOperations } = await import('@maocode/processes/contracts')
      // The supervisor lives under the installation home the runtime resolved, not a second reading of the environment.
      const plugin = definePlugin({
        id: 'processes',
        version: '0.1.0',
        operations: processOperations,
        setup: Effect.gen(function* () {
          const runtimeConfig = yield* RuntimeConfig
          return yield* processesPlugin({ ...config, home: runtimeConfig.home }).setup
        }),
      })
      return [withSetupServices<RuntimeConfig, PlatformServices>(plugin, options.platform)]
    },
  })

const codeIntelEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'code-intel',
    description: 'Format-on-write and language-server diagnostics on file edits; code.diagnostics and code.symbols.',
    enabledByDefault: options.enabled,
    config: CodeIntelSettings,
    load: async config => {
      const { codeIntelPlugin } = await import('@maocode/code-intel')
      return [withSetupServices<never, PlatformServices>(codeIntelPlugin(config), options.platform)]
    },
  })

const agentLoopEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'agent-loop',
    description: 'The native agent loop (agent.run and the agent.turn run kind).',
    enabledByDefault: options.enabled,
    config: AgentLoopSettings,
    plugins: config => [
      agentLoopPlugin({
        ...config,
        ...(config.defaultModel === undefined && options.scriptedTurns !== undefined ? { defaultModel: 'scripted/default' } : {}),
      }),
    ],
  })

const WatchtowerConfig = Schema.Struct({ ...WatchtowerOptions.fields, weekly: Schema.optionalKey(WeeklyOptions) })

/**
 * Watchtower and its weekly run kind (`watchtower.weekly`) under one id, so `plugins.builtin.watchtower.config` holds both
 * (`weekly` is the run's options). Imported only when enabled; a scan reads git and `--help` output, never on its own.
 */
const watchtowerEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'watchtower',
    description: 'Watches related harnesses and keeps the feature map and COMPARISON.md current (watchtower.* and the watchtower.weekly run kind).',
    enabledByDefault: options.enabled,
    config: WatchtowerConfig,
    load: async config => {
      const { watchtowerPlugin, watchtowerWeeklyPlugin } = await import('@maocode/watchtower')
      const { weekly, ...settings } = config
      // The git cache lives under the installation home the runtime resolved, unless the config names another one.
      const plugin = definePlugin({
        id: 'watchtower',
        version: '0.1.0',
        operations: watchtowerOperations,
        setup: Effect.gen(function* () {
          const runtimeConfig = yield* RuntimeConfig
          return yield* watchtowerPlugin({ home: runtimeConfig.home, ...settings }).setup
        }),
      })
      return [withSetupServices<RuntimeConfig | SqlClient.SqlClient, PlatformServices>(plugin, options.platform), watchtowerWeeklyPlugin(weekly ?? {})]
    },
  })

export interface CliBuiltinsOptions {
  readonly project: string
  readonly enabled: ReadonlySet<Capability>
  readonly platform: Layer.Layer<PlatformServices>
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** Turn on auto-workspace provisioning for the threads this profile creates. */
  readonly autoWorkspace: boolean
}

/**
 * The runtime's built-ins plus one entry per capability. Entries stay in the list even when the command does not turn
 * them on, so a config that enables one is honoured (and unknown built-in ids still fail); `enabledByDefault` is what
 * keeps `mao ops` from loading model providers, the tools and the agent loop.
 */
export const cliBuiltins = (options: CliBuiltinsOptions): ReadonlyArray<BuiltinPlugin> => {
  const entry = {
    platform: options.platform,
    project: options.project,
    scriptedTurns: options.scriptedTurns,
    autoWorkspace: options.autoWorkspace,
  }
  // `config` comes last: its settings registry covers every entry before it.
  return withConfigBuiltin(
    [
      ...builtinPlugins,
      modelsEntry({ ...entry, enabled: options.enabled.has('models') }),
      toolsEntry({ ...entry, enabled: options.enabled.has('tools') }),
      instructionsEntry({ ...entry, enabled: options.enabled.has('instructions') }),
      memoryEntry({ ...entry, enabled: options.enabled.has('memory') }),
      workspaceEntry({ ...entry, enabled: options.enabled.has('workspace') }),
      checkpointsEntry({ ...entry, enabled: options.enabled.has('checkpoints') }),
      processesEntry({ ...entry, enabled: options.enabled.has('processes') }),
      codeIntelEntry({ ...entry, enabled: options.enabled.has('code-intel') }),
      agentLoopEntry({ ...entry, enabled: options.enabled.has('agent-loop') }),
      watchtowerEntry({ ...entry, enabled: options.enabled.has('watchtower') }),
    ],
    { enabledByDefault: options.enabled.has('config') },
  )
}

export interface CliRuntimeOptions {
  readonly project: string
  /** Capabilities the command turns on by default. Omitted: all of them. */
  readonly capabilities?: ReadonlyArray<Capability>
  /** Extra plugins the runtime loads for every command (the ops registry, tests). */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  /** Hot plugin loading. One-shot commands pass `off` so the plugin host is never imported; `config` keeps `plugins.load`. */
  readonly pluginLoad?: 'watch' | 'once' | 'off' | 'config'
  /** Scripted model turns (`MAOCODE_SCRIPTED_MODEL`); turns on the scripted provider. */
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** `chat new --workspace`: new threads get their JJ workspace in `threads.create`. */
  readonly autoWorkspace?: boolean
  readonly mode?: 'local' | 'server'
  /** `server.host` / `server.port` override for the transport the server profile binds. */
  readonly server?: { readonly host?: string; readonly port?: number }
}

/**
 * The composition root of every command: the local (or server) runtime profile with the CLI's built-in list.
 * It is an effect because the tools and workspace plugins need the platform services the caller provides.
 */
export const cliRuntimeLayer = (options: CliRuntimeOptions) =>
  Effect.gen(function* () {
    const platform = yield* Effect.context<PlatformServices>()
    const enabled = new Set<Capability>(options.capabilities ?? capabilities)
    const builtins = cliBuiltins({
      project: options.project,
      enabled,
      platform: Layer.succeedContext(platform),
      scriptedTurns: options.scriptedTurns,
      autoWorkspace: options.autoWorkspace ?? false,
    })
    const profileOptions = {
      project: options.project,
      builtins,
      ...(options.pluginLoad === 'config' ? {} : { pluginLoad: options.pluginLoad ?? 'off' }),
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
      ...(options.server === undefined ? {} : { server: options.server }),
      ...(platformSqlite === undefined ? {} : { sqlite: platformSqlite }),
    }
    return options.mode === 'server' ? server(profileOptions) : local(profileOptions)
  })
