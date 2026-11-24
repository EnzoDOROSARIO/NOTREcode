import type { Plugin } from '@maocode/kernel'
import { Budget } from '@maocode/budgets/contracts'
import { type DecisionRing, decisionsPlugin, tracingPlugin, usagePlugin, type UsageStore } from '@maocode/observability'
import { runsPlugin } from '@maocode/runs'
import { threadsPlugin } from '@maocode/threads'
import { Effect, type FileSystem, type Path, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { invalidConfig, type MaocodeConfig, participantKinds, type RuntimeConfig } from './config.ts'
import type { ConfigStore } from './config-store.ts'
import type { LiveConfig } from './live-config.ts'
import type { FederationMount } from './federation-mount.ts'
import { McpConfig } from './mcp-endpoint.ts'
import type { PluginManifest } from './manifest.ts'
import { drainObserversOnClose } from './observers.ts'
import type { PluginControl } from './plugin-control.ts'
import type { Secrets } from './secrets.ts'
import type { TrustStore } from './trust.ts'
import { TriggersRuntime } from './triggers-builtin.ts'
import { reviewsBuiltin } from './reviews-builtin.ts'
import { relayBuiltin } from './relay-builtin.ts'
import { backlogBuiltin } from './backlog-builtin.ts'
import { ContentRuntime } from './content-builtins.ts'
import { goalsBuiltin } from './goals-builtin.ts'
import { webToolsBuiltin } from './web-tools-builtin.ts'
import { artifactsBuiltin } from './artifacts-builtin.ts'
import { isBuiltinEnabled } from './builtin-enabled.ts'

/** What every generation's plugin setups may use. A built-in needing another root service adds it here and to the profile. */
export type RuntimeServices =
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path
  | UsageStore
  | DecisionRing
  | Secrets
  | RuntimeConfig
  | FederationMount
  | TrustStore
  | ChildProcessSpawner.ChildProcessSpawner
  | PluginControl
  | ConfigStore
  | LiveConfig

/** What a built-in says about itself beyond its id, description and config: requirements, capabilities, onboarding. */
export type BuiltinManifest = Omit<PluginManifest, 'id' | 'entry' | 'config'>

/** A built-in plugin as data: its config Schema is decoded once at boot, from `plugins.builtin.<id>.config`. */
export interface BuiltinPlugin {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  /** When `enabled` is unset, the entry also loads if its config asks for it (budgets: once a budget is defined). */
  readonly enabledWhen?: (config: Schema.Json) => boolean
  readonly resolve: (config: Schema.Json) => Effect.Effect<ReadonlyArray<Plugin<RuntimeServices>>, Schema.SchemaError>
  /** The config Schema `resolve` decodes, as data: the settings registry (`@maocode/config`) reads its fields, defaults and descriptions. */
  readonly configSchema?: Schema.Codec<unknown, unknown>
  /** Requirements, capabilities and onboarding steps, read by the plugin manager (`plugins.info`, `onboarding.status`). */
  readonly manifest?: BuiltinManifest
  /**
   * Top-level config fields a thread may override (`config.set --thread`): the plugin reads them per call through
   * `config.resolve { key: '<id>.<field>', threadId }`. Every other field applies to the whole installation or project.
   */
  readonly threadSettings?: ReadonlyArray<string>
}

type BuiltinOptions<A> = {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly enabledWhen?: (config: Schema.Json) => boolean
  readonly config: Schema.Codec<A, unknown>
  readonly manifest?: BuiltinManifest
  readonly threadSettings?: ReadonlyArray<string>
} & (
  | { readonly plugins: (config: A) => ReadonlyArray<Plugin<RuntimeServices>> }
  /** Imported only when the entry is enabled, so a boot that leaves it off never evaluates its module. */
  | { readonly load: (config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }
)

export const builtin = <A>(options: BuiltinOptions<A>): BuiltinPlugin => ({
  id: options.id,
  description: options.description,
  enabledByDefault: options.enabledByDefault,
  configSchema: options.config,
  ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
  ...(options.enabledWhen === undefined ? {} : { enabledWhen: options.enabledWhen }),
  ...(options.threadSettings === undefined ? {} : { threadSettings: options.threadSettings }),
  resolve: config =>
    Effect.flatMap(Schema.decodeUnknownEffect(options.config)(config, { onExcessProperty: 'error', errors: 'all' }), decoded =>
      'load' in options ? Effect.promise(() => options.load(decoded)) : Effect.succeed(options.plugins(decoded)),
    ),
})

const NoConfig = Schema.Struct({})

const RunsConfig = Schema.Struct({
  /** How often `runs.watch` re-reads the journal for events another process wrote. Default 1000. */
  pollIntervalMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))),
  /** How often the timer fiber looks for durable timers another process parked. Default 30000. */
  timerPollIntervalMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))),
  /** How long a driving process owns a run without a heartbeat; recovery elsewhere waits this long after a crash. Default 15000. */
  leaseMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 3_600_000 }))),
  /** How often a driving process extends its lease. Keep it well under `leaseMillis`. Default 5000. */
  heartbeatMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))),
})

const runsOptionsOf = (config: typeof RunsConfig.Type) => ({
  ...(config.pollIntervalMillis === undefined ? {} : { pollInterval: config.pollIntervalMillis }),
  ...(config.timerPollIntervalMillis === undefined ? {} : { timerPollInterval: config.timerPollIntervalMillis }),
  ...(config.leaseMillis === undefined ? {} : { lease: config.leaseMillis }),
  ...(config.heartbeatMillis === undefined ? {} : { heartbeat: config.heartbeatMillis }),
})

const BudgetsConfig = Schema.Struct({
  /** Budgets as config; `mao budgets set` stores more, and a stored budget shadows a config one with the same id. */
  budgets: Schema.optionalKey(Schema.Array(Budget)),
  /** Operations the guard checks before they run. Default: models.invoke, agent.run, code.run, triggers.admit. */
  operations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** Output tokens a model call is estimated at when its request sets none. Default 4096. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))),
  /** How long cached spend totals, definitions and prices are trusted before they are read again. Default 5000. */
  cacheMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3_600_000 }))),
})

const InboxConfig = Schema.Struct({
  /** Participants `@name` mentions resolve to before they post in a thread. */
  directory: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.NonEmptyString, kind: Schema.Literals(participantKinds), name: Schema.optionalKey(Schema.String) })),
  ),
  /** OS notifications for inbox rows. Off by default: a popup interrupts the user and spawns a process. */
  desktopNotifications: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.Boolean,
      command: Schema.optionalKey(Schema.NonEmptyString),
      kinds: Schema.optionalKey(Schema.Array(Schema.Literals(['needsApproval', 'failed', 'finished', 'mentioned', 'notification']))),
    }),
  ),
  /** Record the notifications programs send with terminal escapes (OSC 9/99/777). On by default; the escapes are stripped from output either way. */
  terminalNotifications: Schema.optionalKey(Schema.Boolean),
})

/**
 * The plugins a runtime loads unless config says otherwise. Later steps (models, tools, agent loop, …) append an
 * entry here or pass `builtins: [...builtinPlugins, entry]` to a profile; no code path changes.
 */
export const builtinPlugins: ReadonlyArray<BuiltinPlugin> = [
  builtin({ id: 'threads', description: 'Threads, messages and presence.', enabledByDefault: true, config: NoConfig, plugins: () => [threadsPlugin] }),
  builtin({
    id: 'runs',
    description: 'Durable runs: journal, approvals, pins, recovery at boot.',
    enabledByDefault: true,
    config: RunsConfig,
    plugins: config => [runsPlugin(runsOptionsOf(config))],
  }),
  // After threads and runs: the inbox observes runs.* and messages.send, so both must be in the same generation.
  builtin({
    id: 'inbox',
    description: 'Attention inbox: approvals, failures, finished runs, mentions and notifications per participant.',
    enabledByDefault: true,
    config: InboxConfig,
    manifest: { requires: { plugins: ['threads', 'runs'] }, capabilities: { operations: ['inbox.*', 'notifications.deliver'] } },
    load: async config => {
      const inbox = await import('@maocode/inbox')
      const desktop = config.desktopNotifications
      // Its rows are written by detached observe taps: a closing runtime lets them finish before storage closes.
      return [
        drainObserversOnClose(
          config.directory === undefined && config.terminalNotifications === undefined
            ? inbox.inboxPlugin
            : inbox.makeInboxPlugin({
                ...(config.directory === undefined ? {} : { directory: config.directory }),
                ...(config.terminalNotifications === undefined ? {} : { terminalNotifications: config.terminalNotifications }),
              }),
          { timeout: '2 seconds' },
        ),
        ...(desktop?.enabled === true ? [inbox.desktopNotificationsPlugin(desktop)] : []),
      ]
    },
  }),
  // Imported lazily; its MCP client and server modules load only when a server is configured or `mao mcp` runs.
  builtin({
    id: 'mcp',
    description: 'Tool exposure (tools.list), MCP servers as mcp.<server>.<tool> operations (mcp.servers.*), events.watch, and the MCP endpoint.',
    enabledByDefault: true,
    config: McpConfig,
    load: async config => {
      const mcp = await import('@maocode/mcp/plugin')
      return [
        mcp.mcpPlugin({
          ...(config.connectTimeoutSeconds === undefined ? {} : { connectTimeout: `${config.connectTimeoutSeconds} seconds` }),
          ...(config.retainEvents === undefined ? {} : { retainEvents: config.retainEvents }),
          ...(config.defaultExposures === undefined ? {} : { defaultExposures: config.defaultExposures }),
          ...(config.callerWrites === undefined ? {} : { callerWrites: config.callerWrites }),
        }),
      ]
    },
  }),
  builtin({ id: 'usage', description: 'usage.record and usage.report over SQLite.', enabledByDefault: true, config: NoConfig, plugins: () => [usagePlugin] }),
  builtin({
    id: 'decisions',
    description: 'decisions.recent: the last guard refusals.',
    enabledByDefault: true,
    config: NoConfig,
    plugins: () => [decisionsPlugin],
  }),
  // Imported lazily: a boot never evaluates the installer, the git/npm fetchers or the packs until an operation is called.
  builtin({
    id: 'plugin-manager',
    description: 'Install, update, remove, enable, disable and configure plugins and packs, with a lockfile and guided onboarding.',
    enabledByDefault: true,
    config: NoConfig,
    manifest: {
      name: 'Plugin manager',
      capabilities: { operations: ['plugins.*', 'packs.*', 'onboarding.status'], permissions: ['fs', 'net', 'process'] },
    },
    load: async () => [(await import('@maocode/plugin-manager')).pluginManagerPlugin],
  }),
  // One span per operation call costs about 5x a direct call (observability bench); off until an exporter needs it.
  builtin({ id: 'tracing', description: 'One span per operation call.', enabledByDefault: false, config: NoConfig, plugins: () => [tracingPlugin] }),
  builtin({
    id: 'budgets',
    description: 'Budgets: refuse calls before they overspend, alert at 80 %, pause runs at 100 % (cost, tokens, calls, wall time, subscription quota).',
    enabledByDefault: false,
    // Defining a budget is the opt-in: no separate `plugins enable budgets` step.
    enabledWhen: config => Schema.is(Schema.Struct({ budgets: Schema.NonEmptyArray(Schema.Json) }))(config),
    config: BudgetsConfig,
    manifest: { requires: { plugins: ['usage'] } },
    // Imported lazily: a boot with budgets off never evaluates the plugin.
    load: async config => [(await import('@maocode/budgets')).budgetsPlugin(config)],
  }),
  ...TriggersRuntime.builtins(),
  // After triggers: a goal's rounds are a trigger whose action is goals.continue.
  goalsBuiltin(),
  reviewsBuiltin(),
  relayBuiltin(),
  // After threads, runs and reviews: the backlog observes messages.send and the review decisions.
  backlogBuiltin(),
  ...ContentRuntime.builtins(),
  webToolsBuiltin(),
  // After threads: it stores messages.send attachments in a prepare step.
  artifactsBuiltin(),
]

/** The enabled built-ins' plugins, in list order. Unknown ids and invalid plugin configs fail with a recovery hint. */
export const resolveBuiltins = (options: { readonly builtins: ReadonlyArray<BuiltinPlugin>; readonly config: MaocodeConfig }) =>
  Effect.gen(function* () {
    const known = new Set(options.builtins.map(entry => entry.id))
    const unknown = Object.keys(options.config.plugins.builtin).filter(id => !known.has(id))
    if (unknown.length > 0)
      return yield* invalidConfig({
        file: null,
        problem: `plugins.builtin names unknown plugins: ${unknown.join(', ')}`,
        hint: `Use one of ${[...known].join(', ')}; hot plugins go in a plugin directory instead.`,
      })
    const enabled = options.builtins.filter(entry => isBuiltinEnabled(entry, options.config))
    const resolved = yield* Effect.forEach(enabled, entry =>
      entry.resolve(options.config.plugins.builtin[entry.id]?.config ?? {}).pipe(
        Effect.map(plugins => ({ id: entry.id, plugins })),
        Effect.mapError(error =>
          invalidConfig({
            file: null,
            problem: `plugins.builtin.${entry.id}.config is invalid: ${error.message}`,
            hint: `Fix it in config.json, or set plugins.builtin.${entry.id}.enabled to false.`,
          }),
        ),
      ),
    )
    return {
      ids: resolved.map(entry => entry.id),
      plugins: resolved.flatMap(entry => entry.plugins),
      /** Built-in id → the plugin ids it loaded (one entry may load several plugins). */
      members: Object.fromEntries(resolved.map(entry => [entry.id, entry.plugins.map(plugin => plugin.id)])),
    }
  })
