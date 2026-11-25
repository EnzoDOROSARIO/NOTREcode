import { Effect, Option, Result } from 'effect'
import { Dns, IpNetwork, NetAddress } from 'effect/net'

/**
 * The SSRF guard: a fetch may only reach public addresses. Loopback, private (RFC 1918), unique-local, link-local
 * (cloud metadata lives at 169.254.169.254), carrier-grade NAT, multicast, unspecified and reserved ranges are refused,
 * for IP literals and for every address a host name resolves to, on every redirect hop. `allowHosts` lets a user reach
 * an intranet or a local dev server on purpose: exact host names, IP addresses or CIDR ranges.
 */

const reservedNetworks = [
  '0.0.0.0/8',
  '100.64.0.0/10',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '240.0.0.0/4',
  '64:ff9b::/96',
  '2001:db8::/32',
].map(cidr => IpNetwork.fromStringUnsafe(cidr))

const blockedReason = (address: NetAddress.IpAddress): string | undefined => {
  if (NetAddress.isIpv6Address(address)) {
    const mapped = NetAddress.fromIpv4Mapped(address)
    if (Option.isSome(mapped)) return blockedReason(mapped.value)
    if (NetAddress.isUniqueLocal(address)) return 'a unique-local address'
  }
  if (NetAddress.isLoopback(address)) return 'a loopback address'
  if (NetAddress.isUnspecified(address)) return 'an unspecified address'
  if (NetAddress.isLinkLocal(address)) return 'a link-local address'
  if (NetAddress.isMulticast(address)) return 'a multicast address'
  if (NetAddress.isIpv4Address(address) && NetAddress.isPrivate(address)) return 'a private address'
  if (NetAddress.isIpv4Address(address) && NetAddress.isBroadcast(address)) return 'a broadcast address'
  if (reservedNetworks.some(network => IpNetwork.contains(network, address))) return 'a reserved address'
  return undefined
}

export interface AllowList {
  readonly hosts: ReadonlySet<string>
  readonly networks: ReadonlyArray<IpNetwork.IpNetwork>
}

/** Entries are host names (`intranet.example`), IP addresses or CIDR ranges (`10.0.0.0/8`). */
export const allowListOf = (entries: ReadonlyArray<string>): AllowList => {
  const hosts = new Set<string>()
  const networks: Array<IpNetwork.IpNetwork> = []
  for (const entry of entries) {
    const value = entry.trim().toLowerCase()
    const asNetwork = value.includes('/')
      ? IpNetwork.fromString(value)
      : Result.map(NetAddress.ipFromString(value), address => IpNetwork.fromAddressUnsafe(address, NetAddress.width(address)))
    if (Result.isSuccess(asNetwork)) networks.push(asNetwork.success)
    else hosts.add(value)
  }
  return { hosts, networks }
}

const allowed = (allow: AllowList, address: NetAddress.IpAddress) => allow.networks.some(network => IpNetwork.contains(network, address))

/** `[::1]` in a URL is `::1` to the address parser. */
const bareHost = (hostname: string) => (hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname)

export type GuardVerdict = { readonly _tag: 'Allowed' } | { readonly _tag: 'Blocked'; readonly reason: string }

const allowedVerdict: GuardVerdict = { _tag: 'Allowed' }
const blocked = (reason: string): GuardVerdict => ({ _tag: 'Blocked', reason })

/**
 * Whether `url` may be fetched. Without a `Dns` service (a runtime that cannot resolve names) only literals and
 * `localhost` names are checked; the runtime built-in always provides one.
 */
export const checkUrl = (options: { readonly url: URL; readonly allow: AllowList }) =>
  Effect.gen(function* () {
    const host = bareHost(options.url.hostname.toLowerCase())
    if (options.allow.hosts.has(host)) return allowedVerdict
    const literal = NetAddress.ipFromString(host)
    if (Result.isSuccess(literal)) {
      if (allowed(options.allow, literal.success)) return allowedVerdict
      const reason = blockedReason(literal.success)
      return reason === undefined ? allowedVerdict : blocked(`${host} is ${reason}`)
    }
    if (host === 'localhost' || host.endsWith('.localhost')) return blocked(`${host} names this machine`)
    const dns = yield* Effect.serviceOption(Dns.Dns)
    if (Option.isNone(dns)) return allowedVerdict
    const addresses = yield* dns.value.lookup(host).pipe(
      Effect.map(found => ({ _tag: 'Found' as const, found })),
      Effect.catch(error => Effect.succeed({ _tag: 'Unresolved' as const, reason: error.reason })),
    )
    if (addresses._tag === 'Unresolved') return blocked(`${host} does not resolve (${addresses.reason})`)
    for (const address of addresses.found) {
      if (allowed(options.allow, address)) continue
      const reason = blockedReason(address)
      if (reason !== undefined) return blocked(`${host} resolves to ${NetAddress.formatIp(address)}, ${reason}`)
    }
    return allowedVerdict
  })
