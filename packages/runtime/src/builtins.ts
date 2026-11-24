import type { Plugin } from '@maocode/kernel'
import { budgetsPlugin, type DecisionRing, decisionsPlugin, tracingPlugin, usagePlugin, type UsageStore } from '@maocode/observability'
import { runsPlugin } from '@maocode/runs'
import { threadsPlugin } from '@maocode/threads'
import { Effect, type FileSystem, type Path, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { invalidConfig, type MaocodeConfig, participantKinds, type RuntimeConfig } from './config.ts'
import type { FederationMount } from './federation-mount.ts'
import { drainObserversOnClose } from './observers.ts'
import type { Secrets } from './secrets.ts'
import type { TrustStore } from './trust.ts'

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

/** A built-in plugin as data: its config Schema is decoded once at boot, from `plugins.builtin.<id>.config`. */
export interface BuiltinPlugin {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly resolve: (config: Schema.Json) => Effect.Effect<ReadonlyArray<Plugin<RuntimeServices>>, Schema.SchemaError>
}

type BuiltinOptions<A> = {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly config: Schema.Codec<A, unknown>
} & (
  | { readonly plugins: (config: A) => ReadonlyArray<Plugin<RuntimeServices>> }
  /** Imported only when the entry is enabled, so a boot that leaves it off never evaluates its module. */
  | { readonly load: (config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }
)

export const builtin = <A>(options: BuiltinOptions<A>): BuiltinPlugin => ({
  id: options.id,
  description: options.description,
  enabledByDefault: options.enabledByDefault,
  resolve: config =>
    Effect.flatMap(Schema.decodeUnknownEffect(options.config)(config, { onExcessProperty: 'error', errors: 'all' }), decoded =>
      'load' in options ? Effect.promise(() => options.load(decoded)) : Effect.succeed(options.plugins(decoded)),
    ),
})

const NoConfig = Schema.Struct({})

const RunsConfig = Schema.Struct({ pollIntervalMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))) })

const BudgetsConfig = Schema.Struct({
  operations: Schema.Array(Schema.NonEmptyString),
  budgets: Schema.Array(
    Schema.Struct({
      subject: Schema.Literals(['participant', 'thread']),
      id: Schema.optionalKey(Schema.String),
      limitMicros: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
      windowMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }))),
    }),
  ),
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
    plugins: config => [runsPlugin(config.pollIntervalMillis === undefined ? {} : { pollInterval: config.pollIntervalMillis })],
  }),
  // After threads and runs: the inbox observes runs.* and messages.send, so both must be in the same generation.
  builtin({
    id: 'inbox',
    description: 'Attention inbox: approvals, failures, finished runs, mentions and notifications per participant.',
    enabledByDefault: true,
    config: InboxConfig,
    load: async config => {
      const inbox = await import('@maocode/inbox')
      const desktop = config.desktopNotifications
      // Its rows are written by detached observe taps: a closing runtime lets them finish before storage closes.
      return [
        drainObserversOnClose(config.directory === undefined ? inbox.inboxPlugin : inbox.makeInboxPlugin({ directory: config.directory }), {
          timeout: '2 seconds',
        }),
        ...(desktop?.enabled === true ? [inbox.desktopNotificationsPlugin(desktop)] : []),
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
  // One span per operation call costs about 5x a direct call (observability bench); off until an exporter needs it.
  builtin({ id: 'tracing', description: 'One span per operation call.', enabledByDefault: false, config: NoConfig, plugins: () => [tracingPlugin] }),
  builtin({
    id: 'budgets',
    description: 'Spend budgets as an admit guard.',
    enabledByDefault: false,
    config: BudgetsConfig,
    plugins: config => [budgetsPlugin(config)],
  }),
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
    const enabled = options.builtins.filter(entry => options.config.plugins.builtin[entry.id]?.enabled ?? entry.enabledByDefault)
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
    return { ids: resolved.map(entry => entry.id), plugins: resolved.flatMap(entry => entry.plugins) }
  })
