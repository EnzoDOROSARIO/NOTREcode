import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * One machine on the tailnet, as `tailscale status --json` describes it: a name a person recognizes, where it is, and
 * how to reach it. Never the owner's tailnet in a test fixture: the plugin reads this machine's tailnet at call time.
 */
export const Machine = Schema.Struct({
  /** The first DNS label: `box-a` for `box-a.tail0000.ts.net.`. */
  name: Schema.String,
  /** The MagicDNS name without its trailing dot, when the tailnet has MagicDNS. */
  dnsName: Schema.String,
  /** What the OS reports: `macOS`, `linux`, `windows`, `iOS`, `android`, … */
  os: Schema.String,
  /** The first `100.x` IPv4 address, so a caller can reach it without MagicDNS. */
  address: Schema.String,
  online: Schema.Boolean,
  /** When it was last seen, in epoch milliseconds; `null` for a machine that is online or was never seen. */
  lastSeen: Schema.NullOr(Schema.Int),
})
export type Machine = typeof Machine.Type

/** Why a Tailscale operation could not answer, with the one step that fixes it (never a dead end). */
export class TailscaleUnavailable extends Schema.TaggedError<TailscaleUnavailable>()('TailscaleUnavailable', {
  reason: Schema.Literals(['not-installed', 'not-connected', 'permission', 'https', 'timeout', 'failed']),
  message: Schema.String,
  hint: Schema.String,
}) {}

export const tailscaleMachines = defineOperation({
  id: 'tailscale.machines',
  kind: 'query',
  description:
    'The machines on this tailnet, as `tailscale status --json` reports them: online machines first, this machine left out, each with its MagicDNS name, OS, first 100.x address and when it was last seen. A missing or disconnected Tailscale answers a hint with the installation step. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({
    /** The tailnet's MagicDNS suffix, e.g. `tail0000.ts.net`; null when the tailnet has MagicDNS off. */
    tailnet: Schema.NullOr(Schema.String),
    /** This machine, as the suggestion and serve features name it. */
    self: Machine,
    machines: Schema.Array(Machine),
  }),
  error: TailscaleUnavailable,
})
