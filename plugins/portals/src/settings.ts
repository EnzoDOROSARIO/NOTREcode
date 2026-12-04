import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.portals.config`), schema-only so the runtime reads it without loading the
 * plugin. Every field has a default: enabling portals needs nothing else.
 */

const Seconds = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

export const PortalsOptions = Schema.Struct({
  /**
   * Lifetime of a new portal when `portals.open` names no `ttlSeconds`. Default 28 800 (8 hours), or `maxTtlSeconds`
   * when that is lower: an unset lifetime is always one the operations accept.
   */
  defaultTtlSeconds: Schema.optionalKey(Seconds(60, 31_536_000)).annotate({
    description:
      'How long a portal a thread opens stays reachable when `portals.open` names no lifetime. Default 28 800 seconds (8 hours), or `maxTtlSeconds` when that is lower.',
  }),
  /** The longest a portal may live, and what `portals.extend` may reach without an approval. Default 604 800 (7 days). */
  maxTtlSeconds: Schema.optionalKey(Seconds(60, 31_536_000)).annotate({
    description: 'The longest a portal may live, and the lifetime `portals.extend` may reach without an approval. Default 604 800 seconds (7 days).',
  }),
  /** Contribute the status-bar count of this thread's open portals. Default true. */
  panel: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Contribute the status-bar count of this thread's open portals. Default true.",
    default: true,
  }),
  /**
   * The public-link tunnel `portals.publish` runs. Unset — the default — leaves public links off: nothing leaves this
   * machine until a person names the command that exposes a portal.
   */
  publish: Schema.optionalKey(
    Schema.Struct({
      command: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)).annotate({
          description:
            'The command `portals.publish` runs to expose a portal, with `{url}` replaced by its `http://127.0.0.1:<port>`, for example `cloudflared tunnel --url {url}`. Unset: public links are off.',
        }),
      ),
    }).annotate({
      description: 'The public-link tunnel `portals.publish` runs. Unset, the default: public links are off and nothing leaves this machine.',
    }),
  ),
})
export type PortalsOptions = typeof PortalsOptions.Type

export interface PortalsSettings {
  readonly defaultTtlSeconds: number
  readonly maxTtlSeconds: number
  readonly panel: boolean
  /** The tunnel command template, or `undefined` while public links are off. */
  readonly publishCommand: string | undefined
}

const portalsDefaults = {
  defaultTtlSeconds: 8 * 60 * 60,
  maxTtlSeconds: 7 * 24 * 60 * 60,
  panel: true,
} as const

export const settingsOf = (options: PortalsOptions): PortalsSettings => {
  const maxTtlSeconds = options.maxTtlSeconds ?? portalsDefaults.maxTtlSeconds
  return {
    // An unset lifetime never exceeds the maximum, so `portals.open` without a `ttlSeconds` is never refused by it.
    defaultTtlSeconds: options.defaultTtlSeconds ?? Math.min(portalsDefaults.defaultTtlSeconds, maxTtlSeconds),
    maxTtlSeconds,
    panel: options.panel ?? portalsDefaults.panel,
    publishCommand: options.publish?.command,
  }
}
