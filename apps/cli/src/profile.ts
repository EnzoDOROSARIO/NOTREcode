import { AgentLoopSettings } from '@maocode/agent-loop/settings'
import { ThreadSettings } from '@maocode/agent-loop/thread-settings'
import { definePlugin, type Plugin } from '@maocode/kernel'
import type { ScriptedStep } from '@maocode/models'
import { ModelsSettings } from '@maocode/models/settings'
import { CodeIntelSettings } from '@maocode/code-intel/contracts'
import { CodemodeSettings, ToolMode } from '@maocode/codemode/contracts'
import { withConfigBuiltin } from '@maocode/config/builtin'
import { pluginManagerBuiltin } from '@maocode/plugin-manager/builtin'
import { builtin, builtinPlugins, local, resolveSetting, RuntimeConfig, server, type BuiltinPlugin, type RuntimeServices } from '@maocode/runtime'
import { ApprovalMode, approvalOperations, shellMutations } from '@maocode/tools-core/contracts'
import type { ShellJobs, Workspace } from '@maocode/tools-core'
import { SessionsSettings } from '@maocode/sessions/contracts'
import { AiAccountsOptions } from '@maocode/ai-accounts/options'
import { WatchtowerOptions, WeeklyOptions } from '@maocode/watchtower/options'
import { watchtowerOperations } from '@maocode/watchtower/contracts'
import { Effect, type FileSystem, Layer, Option, type Path, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import type { HttpClient } from 'effect/http/HttpClient'
import type { ChildProcessSpawner } from 'effect/process'
import { capabilities, type Capability } from './capabilities.ts'

/** Optional capabilities: the ids live in `./capabilities.ts`, so a command that reads them never loads this profile. */
export { capabilities, type Capability } from './capabilities.ts'

const NoConfig = Schema.Struct({})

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

/** The fetch client, imported only when a provider plugin sets up: a command that never builds one never loads it. */
const fetchClient = Layer.unwrap(Effect.promise(() => import('effect/http/FetchHttpClient')).pipe(Effect.map(module => module.layer)))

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
    load: async config => {
      const { modelsPlugins, offlineModels, scriptedModels } = await import('@maocode/models')
      return [
        // The runtime decoded this config with ModelsSettings before calling us, so it is already validated.
        ...modelsPlugins(config, fetchClient),
        ...(options.scriptedTurns === undefined ? [] : [scriptedModels({ turns: options.scriptedTurns })]),
        // The fallback a fresh installation answers with until an account exists: free, no network, says how to add one.
        offlineModels(),
      ]
    },
  })

const toolsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'tools',
    description: 'File and shell tools, scoped to the project (or the thread workspace when workspace-jj records one).',
    enabledByDefault: options.enabled,
    config: NoConfig,
    load: async () => {
      const { approvalsPlugin, ShellJobs, toolsCorePlugin, Workspace } = await import('@maocode/tools-core')
      const { contextEnvPlugin } = await import('./context-env.ts')
      /**
       * The default approval policy, with its default mode read from the installation's `approvals.mode` (a project may
       * tighten it; the runtime rebuilds this plugin when it changes) and each thread's own `approvals.mode` read per
       * guarded call through `config.resolve`. The tools plugin itself stays policy-free, so a different policy can replace
       * this entry.
       */
      const configApprovals = definePlugin({
        id: 'approvals',
        version: '1.0.0',
        operations: approvalOperations,
        setup: Effect.gen(function* () {
          const config = yield* RuntimeConfig
          return yield* approvalsPlugin({
            defaultMode: config.approvals.mode,
            commands: commandOperations,
            threadMode: thread => resolveSetting({ key: 'approvals.mode', threadId: thread, schema: ApprovalMode, threadOnly: true }),
          }).setup
        }),
      })
      return [
        withSetupServices<never, Workspace | ShellJobs | PlatformServices>(
          toolsCorePlugin(),
          Layer.mergeAll(Workspace.layer(options.project), ShellJobs.layer, options.platform),
        ),
        configApprovals,
        contextEnvPlugin({ project: options.project }),
      ]
    },
  })

const instructionsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'instructions',
    description: 'AGENTS.md, CLAUDE.md and rule discovery for the project.',
    enabledByDefault: options.enabled,
    config: NoConfig,
    load: async () => {
      const { instructionsPlugin } = await import('@maocode/instructions')
      return [instructionsPlugin()]
    },
  })

const memoryEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'memory',
    description: 'Durable notes, ranked search and prompt-ready digests.',
    enabledByDefault: options.enabled,
    config: NoConfig,
    load: async () => {
      const { memoryPlugin } = await import('@maocode/memory')
      return [memoryPlugin()]
    },
  })

const WorkspaceConfig = Schema.Struct({
  /** Give every new thread its own JJ workspace when it is created; per thread, before its first message. Default off. */
  autoWorkspace: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Give every new thread its own JJ workspace when it is created; per thread, before its first message. Default off.',
  }),
})

const workspaceEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'workspace',
    description: 'One JJ workspace per thread; file and shell tools resolve inside it.',
    manifest: { requires: { plugins: ['threads', 'tools'] } },
    enabledByDefault: options.enabled,
    config: WorkspaceConfig,
    threadSettings: ['autoWorkspace'],
    load: async config => {
      const { workspaceJjPlugin } = await import('@maocode/workspace-jj')
      return [
        withSetupServices<SqlClient.SqlClient, PlatformServices>(
          workspaceJjPlugin({
            autoWorkspace: {
              projectRoot: options.project,
              // `--workspace` forces it for this command; otherwise the config decides, per thread when it has its own value.
              when: scope =>
                options.autoWorkspace
                  ? Effect.succeed(true)
                  : scope.thread === undefined
                    ? Effect.succeed(config.autoWorkspace ?? false)
                    : Effect.map(
                        resolveSetting({ key: 'workspace.autoWorkspace', threadId: scope.thread, schema: Schema.Boolean, threadOnly: true }),
                        Option.getOrElse(() => false),
                      ),
            },
          }),
          options.platform,
        ),
      ]
    },
  })

const CheckpointsConfig = Schema.Struct({
  /** `false` keeps manual `checkpoints.create` and skips the automatic checkpoint at every turn start. */
  eachTurn: Schema.optionalKey(Schema.Boolean).annotate({
    description: '`false` keeps manual `checkpoints.create` and skips the automatic checkpoint at every turn start.',
  }),
  /** Checkpoints kept per thread (default 100); older ones go with the blobs only they used. */
  retention: Schema.optionalKey(
    Schema.Struct({ maxPerThread: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))) }),
  ).annotate({ description: 'Checkpoints kept per thread (default 100); older ones go with the blobs only they used.' }),
})

/** After runs, threads (runtime) and workspace-jj (above): its turn seam wraps `runs.start`, its rewind reads the JJ workspace. */
const checkpointsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'checkpoints',
    description: 'A checkpoint at every agent turn start; rewind files and conversation together.',
    manifest: { requires: { plugins: ['runs', 'threads'] } },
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
  /** Turn the notifications a process prints (OSC 9/99/777) into inbox rows for whoever started it. Default true. */
  terminalNotifications: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Turn the notifications a process prints (OSC 9/99/777) into inbox rows for whoever started it. Default true.',
  }),
  /** How often the supervisor reads the OSC notifications a process printed. Default 1 000 ms. */
  notifyPollMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 60_000 }))).annotate({
    description: 'How often the supervisor reads the OSC notifications a process printed. Default 1 000 ms.',
  }),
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
    manifest: { requires: { plugins: ['tools'] } },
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
    manifest: { requires: { plugins: ['runs', 'threads', 'models'] } },
    enabledByDefault: options.enabled,
    config: AgentLoopSettings,
    threadSettings: ThreadSettings.fields,
    load: async config => {
      const { agentLoopPlugin } = await import('@maocode/agent-loop')
      return [
        agentLoopPlugin({
          ...config,
          ...(config.defaultModel === undefined && options.scriptedTurns !== undefined ? { defaultModel: 'scripted/default' } : {}),
        }),
      ]
    },
  })

/**
 * Code mode (`code.run`, `code.api`) and its tool modes for the agent loop. Off by default: the sandbox spawns a process.
 * `toolMode` may be set per thread; the tool-mode decorator reads it on every model call through `config.resolve`.
 */
const codemodeEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'codemode',
    description: 'Code mode: agents write one TypeScript program against the typed API of their tools (code.run, code.api).',
    manifest: { requires: { plugins: ['models'] } },
    enabledByDefault: false,
    config: CodemodeSettings,
    threadSettings: ['toolMode'],
    load: async config => {
      const { codemodePlugin, codemodeToolModePlugin } = await import('@maocode/codemode')
      return [
        withSetupServices<SqlClient.SqlClient, PlatformServices>(codemodePlugin(config), options.platform),
        codemodeToolModePlugin(config, {
          threadMode: thread => resolveSetting({ key: 'codemode.toolMode', threadId: thread, schema: ToolMode, threadOnly: true }),
        }),
      ]
    },
  })

/**
 * The searchable archive of Claude Code, Codex, opencode and pi sessions plus maocode threads. Imported only when
 * enabled; other tools' directories are read only once the user enables their source (the onboarding step).
 */
const sessionsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'sessions',
    description: 'Search archive of Claude Code, Codex, opencode and pi sessions and maocode threads (sessions.*), local only.',
    enabledByDefault: options.enabled,
    config: SessionsSettings,
    manifest: {
      name: 'Session archive',
      capabilities: { operations: ['sessions.*'], permissions: ['fs'] },
      onboarding: [
        {
          id: 'session-sources',
          title: 'Choose which agent sessions to search',
          hint: "Enable a source to index that tool's local session files (read only, never sent anywhere), then index them.",
          check: { operation: 'sessions.sources', path: 'enabledExternal' },
          action: {
            operation: 'sessions.enable',
            input: { source: '{{source}}', enabled: true },
            label: 'Enable source',
            prompts: [{ key: 'source', label: 'Source', default: 'claude', choices: ['claude', 'codex', 'opencode', 'pi'] }],
          },
          command: 'mao sessions enable claude && mao sessions index',
          optional: true,
          // Reading another tool's session files is the user's call, never an unattended default.
          unattended: 'leave',
        },
        {
          id: 'import-recent',
          title: 'Import your most recent sessions',
          hint: 'Index the enabled sources and import the three most recent sessions as maocode threads, to pick up where you left off.',
          check: { operation: 'sessions.sources', path: 'importedExternal' },
          action: { operation: 'sessions.importRecent', input: { limit: 3 }, label: 'Import 3 sessions' },
          command: 'mao sessions index && mao sessions import <id>',
          optional: true,
          unattended: 'leave',
        },
      ],
    },
    load: async config => {
      const { sessionsPlugin, settingsImportPlugin } = await import('@maocode/sessions')
      return [
        withSetupServices<SqlClient.SqlClient, PlatformServices>(sessionsPlugin(config), options.platform),
        withSetupServices<never, PlatformServices>(settingsImportPlugin({}), options.platform),
      ]
    },
  })

/**
 * Several accounts per provider through the official CLIs. Imported only when enabled (`mao setup` and the commands
 * that route turns turn it on); its onboarding step adopts the CLI logins already on this machine.
 */
const aiAccountsEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'ai-accounts',
    description: 'AI accounts: Claude Code, Codex, OpenCode and Copilot logins (one CLI profile each) and API keys, routed per turn (accounts.*).',
    enabledByDefault: options.enabled,
    config: AiAccountsOptions,
    manifest: {
      name: 'AI accounts',
      capabilities: { operations: ['accounts.*'], permissions: ['fs', 'process'] },
      onboarding: [
        {
          id: 'adopt-logins',
          title: 'Use the CLI logins already on this machine',
          hint: 'Claude Code, Codex, OpenCode or Copilot CLI profiles were found: adopt them as accounts. maocode runs the official CLI on its own profile and never reads its tokens.',
          check: { operation: 'accounts.detect', path: 'settled', anyOf: [true] },
          action: { operation: 'accounts.adopt', input: {}, label: 'Adopt logins' },
          command: 'mao accounts adopt',
          optional: true,
        },
        {
          // Dogfooding F7: an adopted subscription runs turns only as its CLI's agent, and no runtime was loaded.
          id: 'agent-runtimes',
          title: 'Turn on the runtime of your signed-in subscription',
          hint: 'A signed-in Claude Code or Codex login runs turns only through its official CLI, as the `claude-code` or `codex` agent: turn on their runtimes.',
          // Done when no signed-in subscription waits for a runtime (`runtimesMissing` empty) or models are not loaded.
          check: { operation: 'models.recommend', path: 'runtimesMissing', anyOf: [[], null] },
          action: { operation: 'plugins.enable', input: { id: 'agent-runtimes' }, label: 'Turn on the runtimes' },
          command: 'mao plugins enable agent-runtimes',
          optional: true,
        },
      ],
    },
    load: async config => {
      const { aiAccountsModelsPlugin, aiAccountsPlugin } = await import('@maocode/ai-accounts')
      return [withSetupServices<SqlClient.SqlClient, PlatformServices>(aiAccountsPlugin(config), options.platform), aiAccountsModelsPlugin()]
    },
  })

/**
 * Claude Code and Codex as agents (`claude-code`, `codex`), on the accounts ai-accounts selects. Off by default: a turn
 * through them spends the user's subscription, and a project may load its own runtime for the same agent id from a
 * plugin file. Setup turns it on once a signed-in subscription needs it (ai-accounts' `agent-runtimes` step).
 */
const agentRuntimesEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'agent-runtimes',
    description: 'Claude Code and Codex as agents (claude-code, codex): turns run through the official CLIs, on the accounts ai-accounts selects.',
    enabledByDefault: false,
    config: NoConfig,
    manifest: { name: 'Agent runtimes', requires: { plugins: ['agent-loop', 'runs'] }, capabilities: { permissions: ['process'] } },
    load: async () => {
      const { claudeCodeRuntime, codexRuntime } = await import('@maocode/agent-runtimes')
      return [
        withSetupServices<never, PlatformServices>(claudeCodeRuntime(), options.platform),
        withSetupServices<never, PlatformServices>(codexRuntime(), options.platform),
      ]
    },
  })

const WatchtowerConfig = Schema.Struct({
  ...WatchtowerOptions.fields,
  /** The weekly run kind (`watchtower.weekly`): when it skips because a scan is fresh, and where it writes the report. */
  weekly: Schema.optionalKey(WeeklyOptions).annotate({
    description: 'The weekly run kind (`watchtower.weekly`): when it skips because a scan is fresh, and where it writes the report.',
  }),
})

/**
 * Watchtower and its weekly run kind (`watchtower.weekly`) under one id, so `plugins.builtin.watchtower.config` holds both
 * (`weekly` is the run's options). Imported only when enabled; a scan reads git and `--help` output, never on its own.
 */
const watchtowerEntry = (options: EntryOptions): BuiltinPlugin =>
  builtin({
    id: 'watchtower',
    description: 'Watches related harnesses and keeps the feature map and COMPARISON.md current (watchtower.* and the watchtower.weekly run kind).',
    manifest: { requires: { plugins: ['runs'] } },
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
      // `docsUrls` are read with the fetch client; the CLI entry provides none, so the entry brings it.
      return [
        withSetupServices<RuntimeConfig | SqlClient.SqlClient, PlatformServices | HttpClient>(plugin, Layer.merge(options.platform, fetchClient)),
        watchtowerWeeklyPlugin(weekly ?? {}),
      ]
    },
  })

export interface CliBuiltinsOptions {
  readonly project: string
  readonly enabled: ReadonlySet<Capability>
  readonly platform: Layer.Layer<PlatformServices>
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** Turn on auto-workspace provisioning for the threads this profile creates. */
  readonly autoWorkspace: boolean
  /** Keep only these built-in entry ids (`ProfileBuiltins`); omitted means every entry. The `config` entry is always added. */
  readonly builtins?: ReadonlyArray<string>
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
  const entries = [
    ...builtinPlugins,
    pluginManagerBuiltin,
    modelsEntry({ ...entry, enabled: options.enabled.has('models') }),
    toolsEntry({ ...entry, enabled: options.enabled.has('tools') }),
    instructionsEntry({ ...entry, enabled: options.enabled.has('instructions') }),
    memoryEntry({ ...entry, enabled: options.enabled.has('memory') }),
    workspaceEntry({ ...entry, enabled: options.enabled.has('workspace') }),
    checkpointsEntry({ ...entry, enabled: options.enabled.has('checkpoints') }),
    processesEntry({ ...entry, enabled: options.enabled.has('processes') }),
    codeIntelEntry({ ...entry, enabled: options.enabled.has('code-intel') }),
    agentLoopEntry({ ...entry, enabled: options.enabled.has('agent-loop') }),
    codemodeEntry({ ...entry, enabled: false }),
    watchtowerEntry({ ...entry, enabled: options.enabled.has('watchtower') }),
    sessionsEntry({ ...entry, enabled: options.enabled.has('sessions') }),
    aiAccountsEntry({ ...entry, enabled: options.enabled.has('ai-accounts') }),
    agentRuntimesEntry({ ...entry, enabled: false }),
  ]
  // `config` comes last: its settings registry covers every entry before it, so a pinned set narrows the registry too.
  const only = options.builtins
  return withConfigBuiltin(only === undefined ? entries : entries.filter(entry => only.includes(entry.id)), { enabledByDefault: options.enabled.has('config') })
}

export interface CliRuntimeOptions {
  readonly project: string
  /** Capabilities the command turns on by default. Omitted: all of them. */
  readonly capabilities?: ReadonlyArray<Capability>
  /** Keep only these built-in entry ids; omitted means every entry (`ProfileBuiltins` feeds it). */
  readonly builtins?: ReadonlyArray<string>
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
    const pinned: Pick<CliBuiltinsOptions, 'builtins'> = options.builtins === undefined ? {} : { builtins: options.builtins }
    const builtins = cliBuiltins({
      project: options.project,
      enabled,
      platform: Layer.succeedContext(platform),
      scriptedTurns: options.scriptedTurns,
      autoWorkspace: options.autoWorkspace ?? false,
      ...pinned,
    })
    const profileOptions = {
      project: options.project,
      builtins,
      ...(options.pluginLoad === 'config' ? {} : { pluginLoad: options.pluginLoad ?? 'off' }),
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
      ...(options.server === undefined ? {} : { server: options.server }),
    }
    return options.mode === 'server' ? server(profileOptions) : local(profileOptions)
  })
