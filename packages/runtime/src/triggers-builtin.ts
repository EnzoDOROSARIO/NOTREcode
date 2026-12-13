import { RuntimeConfig, TrustStore, type TrustStoreShape } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Redacted, Schema } from 'effect'
import type { BuiltinPlugin } from './builtins.ts'
import { builtin } from './builtin.ts'
import { Secrets, type SecretsShape } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const Millis = (maximum: number) => Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum })))

const TriggersConfig = Schema.Struct({
  /** Trigger hops one outside event may cause (a trigger whose action feeds another trigger) before a fire is refused as a loop. */
  maxDepth: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }))).annotate({
    description: 'Trigger hops one outside event may cause (a trigger whose action feeds another trigger) before a fire is refused as a loop.',
  }),
  /** How often `triggers.run` re-reads triggers another process created or changed. Default 5000. */
  reconcileIntervalMillis: Millis(3_600_000).annotate({
    description: 'How often `triggers.run` re-reads triggers another process created or changed. Default 5000.',
  }),
  /** Pause before a stopped source (an exited script) restarts; doubles on repeated failures. Default 5000. */
  restartDelayMillis: Millis(3_600_000).annotate({
    description: 'Pause before a stopped source (an exited script) restarts; doubles on repeated failures. Default 5000.',
  }),
  /** `notre serve` runs the trigger supervisor (`triggers.run`) for as long as it serves. Default true. */
  supervise: Schema.optionalKey(Schema.Boolean).annotate({
    description: '`notre serve` runs the trigger supervisor (`triggers.run`) for as long as it serves. Default true.',
    default: true,
  }),
  /** `POST <path><trigger id>` on the server profile delivers to webhook triggers. Default enabled at `/hooks/`. */
  webhooks: Schema.optionalKey(
    Schema.Struct({ enabled: Schema.Boolean, path: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\/[\w/-]*\/$/))) }),
  ).annotate({ description: '`POST <path><trigger id>` on the server profile delivers to webhook triggers. Default enabled at `/hooks/`.' }),
})

/** The kernel services the triggers plugin reaches: each generation's setup fills them in. */
interface TriggerServices {
  secrets?: SecretsShape
  trust?: TrustStoreShape
  project?: string | null
}

/**
 * The wake primitive (`triggers.*`, `wake.me`). It loads lazily; nothing runs until a trigger exists and a long-lived
 * entry (`notre serve`, `notre triggers run`) opens `triggers.run`. A function, so `builtins.ts` (which this module
 * imports `builtin` from) can call it while building its list.
 */
const triggersBuiltins = (): ReadonlyArray<BuiltinPlugin> => [
  builtin({
    id: 'triggers',
    description:
      'Wake anything on anything: triggers (source + filter + action) over timers, runs, threads, processes, tests, events, webhooks, polls and scripts; wake.me.',
    enabledByDefault: true,
    config: TriggersConfig,
    manifest: {
      tags: ['agents', 'integrations'],
      area: 'models',
      requires: { plugins: ['threads', 'runs'] },
      capabilities: { operations: ['triggers.*', 'wake.*'], permissions: ['process', 'net'] },
    },
    load: async config => {
      const { triggersPlugin } = await loadPlugin('@notrecode/triggers')
      // Filled by each generation's setup; the inner plugin is built once so its supervisor is shared across generations.
      const services: TriggerServices = {}
      const inner = triggersPlugin({
        ...(config.maxDepth === undefined ? {} : { maxDepth: config.maxDepth }),
        ...(config.reconcileIntervalMillis === undefined ? {} : { reconcileInterval: config.reconcileIntervalMillis }),
        ...(config.restartDelayMillis === undefined ? {} : { restartDelay: config.restartDelayMillis }),
        resolveSecret: ref =>
          services.secrets === undefined
            ? Effect.fail('no secrets service')
            : services.secrets.resolve(ref).pipe(
                Effect.map(Redacted.value),
                Effect.mapError(error => error.message),
              ),
        project: Effect.suspend(() => {
          const directory = services.project
          const trust = services.trust
          if (directory === undefined || directory === null || trust === undefined) return Effect.succeed(undefined)
          return trust.status(directory).pipe(
            Effect.map(report => ({ directory, trusted: report.status === 'trusted' })),
            Effect.orElseSucceed(() => ({ directory, trusted: false })),
          )
        }),
      })
      return [
        definePlugin({
          id: inner.id,
          version: inner.version,
          operations: inner.operations ?? [],
          setup: Effect.gen(function* () {
            services.secrets = yield* Secrets
            services.trust = yield* TrustStore
            services.project = (yield* RuntimeConfig).project
            return yield* inner.setup
          }),
        }),
      ]
    },
  }),
]

/** The webhook route prefix the server profile mounts, or undefined when the triggers built-in or its webhooks are off. */
const webhookPrefix = (config: {
  readonly plugins: { readonly builtin: Readonly<Record<string, { readonly enabled?: boolean; readonly config?: unknown } | undefined>> }
}) => {
  const entry = config.plugins.builtin['triggers']
  if (entry?.enabled === false) return undefined
  const decoded = Schema.decodeUnknownOption(TriggersConfig)(entry?.config ?? {})
  if (decoded._tag === 'None') return undefined
  if (decoded.value.webhooks?.enabled === false) return undefined
  return decoded.value.webhooks?.path ?? '/hooks/'
}

/** Whether the server profile keeps the trigger supervisor running. */
const superviseTriggers = (config: {
  readonly plugins: { readonly builtin: Readonly<Record<string, { readonly enabled?: boolean; readonly config?: unknown } | undefined>> }
}) => {
  const entry = config.plugins.builtin['triggers']
  if (entry?.enabled === false) return false
  const decoded = Schema.decodeUnknownOption(TriggersConfig)(entry?.config ?? {})
  return decoded._tag === 'Some' && decoded.value.supervise !== false
}

/** The triggers built-in, and what the server profile reads from its config. */
export const TriggersRuntime = { builtins: triggersBuiltins, webhookPrefix, supervise: superviseTriggers }
