import { Effect, Option, Schema } from 'effect'
import { jsonDocumentOf } from './cli.ts'
import { type Machine, TailscaleUnavailable } from './contracts.ts'
import { notConnectedHint } from './hints.ts'

/**
 * `tailscale status --json`, decoded once with the fields this plugin reads. Unknown fields are ignored: the real
 * program prints dozens more (`CapMap`, `User`, `Health`…), and a release that adds one must not break a read.
 */
const PeerJson = Schema.Struct({
  HostName: Schema.optionalKey(Schema.String),
  DNSName: Schema.optionalKey(Schema.String),
  OS: Schema.optionalKey(Schema.String),
  TailscaleIPs: Schema.optionalKey(Schema.Array(Schema.String)),
  Online: Schema.optionalKey(Schema.Boolean),
  LastSeen: Schema.optionalKey(Schema.String),
})

const StatusJson = Schema.Struct({
  BackendState: Schema.optionalKey(Schema.String),
  Self: Schema.optionalKey(PeerJson),
  Peer: Schema.optionalKey(Schema.Record(Schema.String, PeerJson)),
  CurrentTailnet: Schema.optionalKey(Schema.Struct({ MagicDNSSuffix: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
  MagicDNSSuffix: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
type StatusJson = typeof StatusJson.Type
type PeerJson = typeof PeerJson.Type

const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(StatusJson))

const unavailable = (reason: TailscaleUnavailable['reason'], message: string, hint: string) => new TailscaleUnavailable({ reason, message, hint })

/** `box-a.tail0000.ts.net.` → `box-a.tail0000.ts.net`; an empty name stays empty. */
const withoutTrailingDot = (dnsName: string) => dnsName.replace(/\.+$/u, '')

/** The first DNS label, which is the name the machine has on the tailnet. */
const labelOf = (dnsName: string) => dnsName.split('.')[0] ?? ''

/** The first `100.x` IPv4 address, else the first IPv4, else the first address at all (an IPv6-only machine). */
const addressOf = (addresses: ReadonlyArray<string>): string => {
  const magicDns = addresses.find(address => address.startsWith('100.') && !address.includes(':'))
  if (magicDns !== undefined) return magicDns
  const ipv4 = addresses.find(address => !address.includes(':'))
  return ipv4 ?? addresses[0] ?? ''
}

/** Tailscale's zero time (`0001-01-01T00:00:00Z`) means "online, or never": both read as an absent last-seen. */
const lastSeenOf = (value: string | undefined): number | null => {
  if (value === undefined || value === '') return null
  const millis = Date.parse(value)
  if (Number.isNaN(millis) || millis <= 0) return null
  return millis
}

const machineOf = (peer: PeerJson): Machine => {
  const dnsName = withoutTrailingDot(peer.DNSName ?? peer.HostName ?? '')
  const name = labelOf(dnsName) || (peer.HostName ?? '')
  return {
    name,
    dnsName: dnsName || name,
    os: peer.OS ?? '',
    address: addressOf(peer.TailscaleIPs ?? []),
    online: peer.Online ?? false,
    lastSeen: lastSeenOf(peer.LastSeen),
  }
}

/** Online machines first, then by their tailnet name: stable, so the same tailnet always lists in the same order. */
const ordered = (machines: ReadonlyArray<Machine>): ReadonlyArray<Machine> =>
  [...machines].sort((left, right) => (left.online === right.online ? left.name.localeCompare(right.name) : left.online ? -1 : 1))

export interface Tailnet {
  readonly tailnet: string | null
  readonly self: Machine
  readonly machines: ReadonlyArray<Machine>
}

/**
 * The tailnet as `tailscale.machines` answers it: this machine out of the peer list (it is `self`), the tailnet's
 * MagicDNS suffix when it has one, and a typed `not-connected` answer while a tailnet is logged out or stopped.
 */
export const decodeTailnetStatus = Effect.fn('tailnet status read')(function* (raw: string) {
  const decoded = decodeStatus(jsonDocumentOf(raw))
  if (Option.isNone(decoded))
    return yield* Effect.fail(
      unavailable(
        'failed',
        '`tailscale status --json` printed something that is not its status JSON',
        'Run `tailscale status --json` by hand to see what it prints; a wrapper script or an older tailscale is the usual cause.',
      ),
    )
  const status = decoded.value
  if (status.BackendState !== 'Running')
    return yield* Effect.fail(unavailable('not-connected', `Tailscale is not connected (BackendState ${status.BackendState ?? 'unknown'})`, notConnectedHint))
  const selfJson = status.Self
  if (selfJson === undefined)
    return yield* Effect.fail(
      unavailable('failed', '`tailscale status --json` answered no Self', 'Run `tailscale status --json` by hand to see what it prints.'),
    )

  const self = machineOf(selfJson)
  const peers = Object.values(status.Peer ?? {}).filter(peer => {
    const peerDnsName = withoutTrailingDot(peer.DNSName ?? '')
    return peerDnsName === '' || peerDnsName !== self.dnsName
  })
  return {
    tailnet: status.CurrentTailnet?.MagicDNSSuffix ?? status.MagicDNSSuffix ?? null,
    self,
    machines: ordered(peers.map(machineOf)),
  }
})
