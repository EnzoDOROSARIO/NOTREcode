import { RuntimeConfig } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Redacted, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { SecretReference } from '@notrecode/runtime-contracts/secret-reference'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const Millis = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }))

const TracingConfig = Schema.Struct({
  /** The local SQLite trace store behind `traces.list`, `traces.get` and `runs.inspect`. On whenever tracing is. */
  store: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      /** Spans kept, newest first. Default 20000. */
      maxSpans: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 10_000_000 }))).annotate({
        description: 'Spans kept, newest first. Default 20000.',
      }),
      /** Spans older than this are deleted. Default 168 (7 days). */
      maxAgeHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 * 365 }))).annotate({
        description: 'Spans older than this are deleted. Default 168 (7 days).',
      }),
      /** Spans waiting for their write before new ones are dropped (and reported in health.list). Default 4096. */
      maxQueue: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 1_000_000 }))).annotate({
        description: 'Spans waiting for their write before new ones are dropped (and reported in health.list). Default 4096.',
      }),
    }),
  ).annotate({ description: 'The local SQLite trace store behind `traces.list`, `traces.get` and `runs.inspect`. On whenever tracing is.' }),
  /** Export spans to an OpenTelemetry collector over OTLP/HTTP (JSON). Off unless an endpoint is set. */
  otlp: Schema.optionalKey(
    Schema.Struct({
      /** Collector base URL, e.g. `http://localhost:4318`; spans go to `<endpoint>/v1/traces`. */
      endpoint: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/, { message: 'expected an http(s) URL such as "http://localhost:4318"' })).annotate({
        description: 'Collector base URL, e.g. `http://localhost:4318`; spans go to `<endpoint>/v1/traces`.',
      }),
      /** Header name → `secret:ALIAS`, resolved server-side when the plugin loads (`authorization`, `x-honeycomb-team`, …). */
      headers: Schema.optionalKey(Schema.Record(Schema.String, SecretReference)).annotate({
        description: 'Header name → `secret:ALIAS`, resolved server-side when the plugin loads (`authorization`, `x-honeycomb-team`, …).',
      }),
      serviceName: Schema.optionalKey(Schema.NonEmptyString),
      /** How long spans wait for a fuller batch. Default 5000. */
      exportIntervalMillis: Schema.optionalKey(Millis(600_000)).annotate({ description: 'How long spans wait for a fuller batch. Default 5000.' }),
      /** Spans per request. Default 512. */
      maxBatchSize: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
        description: 'Spans per request. Default 512.',
      }),
      /** Spans waiting to be posted before new ones are dropped (and reported in health.list). Default 4096. */
      maxQueue: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 1_000_000 }))).annotate({
        description: 'Spans waiting to be posted before new ones are dropped (and reported in health.list). Default 4096.',
      }),
      /** Retries of a failed request. Default 3. */
      retries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }))).annotate({
        description: 'Retries of a failed request. Default 3.',
      }),
    }),
  ).annotate({ description: 'Export spans to an OpenTelemetry collector over OTLP/HTTP (JSON). Off unless an endpoint is set.' }),
  /** Also keep `effect/sql` query spans (dozens per run). Default false. */
  includeDatabase: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Also keep `effect/sql` query spans (dozens per run). Default false.' }),
})
type TracingConfig = typeof TracingConfig.Type

/**
 * One span per operation call, kept in the local trace store and optionally exported over OTLP/HTTP. Off by default:
 * a span costs about 5x a direct call (observability bench). OTLP header values are `secret:` references resolved here,
 * server-side, so no credential sits in config.
 */
export const tracingBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'tracing',
    description:
      'One span per operation call, kept in a local trace store (traces.list, traces.get, runs.inspect) and optionally exported to an OpenTelemetry collector.',
    enabledByDefault: false,
    config: TracingConfig,
    manifest: {
      tags: ['observability'],
      area: 'data',
      capabilities: { operations: ['traces.*', 'analytics.*', 'runs.inspect'], permissions: ['net', 'secrets'] },
    },
    // Imported lazily: with tracing off (the default) a boot never evaluates the store, the OTLP encoder or the inspector.
    load: async config => {
      const { makeTracingPlugin } = await import('@notrecode/observability/tracing')
      const options = (headers: Readonly<Record<string, string>>) => ({
        ...(config.store?.enabled === false
          ? {}
          : {
              store: {
                ...(config.store?.maxSpans === undefined ? {} : { maxSpans: config.store.maxSpans }),
                ...(config.store?.maxAgeHours === undefined ? {} : { maxAgeMillis: config.store.maxAgeHours * 3_600_000 }),
                ...(config.store?.maxQueue === undefined ? {} : { maxQueue: config.store.maxQueue }),
              },
            }),
        ...(config.otlp === undefined
          ? {}
          : {
              otlp: {
                endpoint: config.otlp.endpoint,
                headers,
                ...(config.otlp.serviceName === undefined ? {} : { serviceName: config.otlp.serviceName }),
                ...(config.otlp.exportIntervalMillis === undefined ? {} : { exportIntervalMillis: config.otlp.exportIntervalMillis }),
                ...(config.otlp.maxBatchSize === undefined ? {} : { maxBatchSize: config.otlp.maxBatchSize }),
                ...(config.otlp.maxQueue === undefined ? {} : { maxQueue: config.otlp.maxQueue }),
                ...(config.otlp.retries === undefined ? {} : { retries: config.otlp.retries }),
              },
            }),
        ...(config.includeDatabase === undefined ? {} : { includeDatabase: config.includeDatabase }),
      })
      const declared = makeTracingPlugin(options({}))
      return [
        definePlugin({
          id: declared.id,
          version: declared.version,
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const secrets = yield* Secrets
            const headers = yield* Effect.forEach(Object.entries(config.otlp?.headers ?? {}), ([name, ref]) =>
              Effect.map(secrets.resolve(ref), value => [name, Redacted.value(value)] as const),
            )
            return yield* makeTracingPlugin(options(Object.fromEntries(headers))).setup
          }),
        }),
      ]
    },
  })

const HealthConfig = Schema.Struct({
  /** Failures in one streak before the inbox gets one notification. Default 3; 0 never notifies. */
  notifyAfter: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))).annotate({
    description: 'Failures in one streak before the inbox gets one notification. Default 3; 0 never notifies.',
  }),
  /** Entries kept. Default 500. */
  maxEntries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 100_000 }))).annotate({ description: 'Entries kept. Default 500.' }),
})

/**
 * Health (gap P-3): background failures that used to be only logged (usage records, inbox observers and deliveries,
 * trace exports) land in `health.list`, and a repeating one notifies the configured participant's inbox once. On by
 * default: it costs nothing until something fails.
 */
export const healthBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'health',
    description: 'health.list: background failures that would otherwise only be logged, each with a recovery hint; repeated ones notify the inbox.',
    enabledByDefault: true,
    config: HealthConfig,
    manifest: { tags: ['observability'], area: 'advanced', capabilities: { operations: ['health.*'] } },
    // Imported lazily: a boot never evaluates the health plugin's module.
    load: async config => {
      const { healthPlugin } = await loadPlugin('@notrecode/observability')
      const declared = healthPlugin()
      return [
        definePlugin({
          id: declared.id,
          version: declared.version,
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const participant = (yield* RuntimeConfig).participant
            return yield* healthPlugin({
              participant,
              ...(config.notifyAfter === undefined ? {} : { notifyAfter: config.notifyAfter }),
              ...(config.maxEntries === undefined ? {} : { maxEntries: config.maxEntries }),
            }).setup
          }),
        }),
      ]
    },
  })
