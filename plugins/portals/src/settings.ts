import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.portals.config`), schema-only so the runtime reads it without loading the
 * plugin. Every field has a default: enabling portals needs nothing else.
 */

const Seconds = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

export const PortalsOptions = Schema.Struct({
  /** Lifetime of a new portal when `portals.open` names no `ttlSeconds`. Default 28 800 (8 hours). */
  defaultTtlSeconds: Schema.optionalKey(Seconds(60, 31_536_000)).annotate({
    description: 'How long a portal a thread opens stays reachable when `portals.open` names no lifetime. Default 28 800 seconds (8 hours).',
  }),
  /** The longest a portal may live, and what `portals.extend` may reach without an approval. Default 604 800 (7 days). */
  maxTtlSeconds: Schema.optionalKey(Seconds(60, 31_536_000)).annotate({
    description: 'The longest a portal may live, and the lifetime `portals.extend` may reach without an approval. Default 604 800 seconds (7 days).',
  }),
  /** Contribute the status-bar count of this thread's open portals. Default true. */
  panel: Schema.optionalKey(Schema.Boolean).annotate({ description: "Contribute the status-bar count of this thread's open portals. Default true." }),
})
export type PortalsOptions = typeof PortalsOptions.Type

export interface PortalsSettings {
  readonly defaultTtlSeconds: number
  readonly maxTtlSeconds: number
  readonly panel: boolean
}

export const portalsDefaults = {
  defaultTtlSeconds: 8 * 60 * 60,
  maxTtlSeconds: 7 * 24 * 60 * 60,
  panel: true,
} as const

export const settingsOf = (options: PortalsOptions): PortalsSettings => ({
  defaultTtlSeconds: options.defaultTtlSeconds ?? portalsDefaults.defaultTtlSeconds,
  maxTtlSeconds: options.maxTtlSeconds ?? portalsDefaults.maxTtlSeconds,
  panel: options.panel ?? portalsDefaults.panel,
})
