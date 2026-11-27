import { Schema } from 'effect'

/**
 * `plugins.builtin.carrier-lan.config`. The plugin is opt-in and off by default (`enabledByDefault: false` at its
 * entry): it binds a TCP port on every interface of the machine, which only a network a person trusts should see. With it
 * on, a paired installation or a portal viewer on the same network reaches this one directly instead of through the relay;
 * the end-to-end channel, its keys and the match code are the same either way.
 */
export const LanOptions = Schema.Struct({
  /** Local address the listener binds. Default `0.0.0.0:0`: every interface (what a LAN peer needs), an ephemeral port. */
  bindAddr: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[^\s:]+:\d{1,5}$/u))).annotate({
    description: 'Local address the listener binds. Default `0.0.0.0:0`: every interface (what a LAN peer needs), an ephemeral port.',
  }),
  /** How long one candidate address gets to answer before the next one is tried, and before the race falls back. Default 1.5 s. */
  dialTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 30_000 }))).annotate({
    description:
      'How long one candidate address gets to answer before the next one is tried. Default 1500 ms: short enough that an unreachable address costs the race less than the relay’s head start.',
  }),
  /** List internal IPv6 addresses (`::1`, link-local) beside the IPv4 ones. Default true; an IPv4-only network never answers there. */
  hostnames: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'List internal IPv6 addresses (`::1`, link-local) beside the IPv4 ones. Default true; an IPv4-only network never answers there.',
  }),
})
export type LanOptions = typeof LanOptions.Type

/** The config resolved once, so the carrier reads a value instead of re-reading three fields per call. */
export const LanSettings = {
  /** The address the listener binds; every interface with an ephemeral port unless configured. */
  bindAddressOf: (options: LanOptions): string => options.bindAddr ?? '0.0.0.0:0',
  /** One candidate's budget: short, because a distant candidate costs the race the same wait as an absent one. */
  dialTimeoutOf: (options: LanOptions): number => options.dialTimeoutMs ?? 1_500,
  /** Whether the reach lists internal IPv6 addresses too. */
  hostnamesOf: (options: LanOptions): boolean => options.hostnames ?? true,
}

export const bindAddressOf = LanSettings.bindAddressOf
export const dialTimeoutOf = LanSettings.dialTimeoutOf
export const hostnamesOf = LanSettings.hostnamesOf
