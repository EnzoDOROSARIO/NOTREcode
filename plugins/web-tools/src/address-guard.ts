import { Effect, Option, Result } from 'effect'
import { Dns, IpNetwork, NetAddress } from 'effect/net'

/* oxlint-disable antislop/no-export-bag -- the one address-guard seam: web.fetch's guard, the artifacts URL guard and
   the dial pin (`pinned-lookup.ts`) resolve a name and read the same verdict from these three helpers, so splitting them
   would thread one allow list and one verdict shape through every caller. */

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

/** What a name resolved to, or why the resolver could not answer; an unresolvable name is refused, never guessed. */
export type Resolution =
  | { readonly _tag: 'Found'; readonly addresses: ReadonlyArray<NetAddress.IpAddress> }
  | { readonly _tag: 'Unresolved'; readonly reason: string }

export interface AddressCheck {
  readonly verdict: GuardVerdict
  /** The addresses a connection may go to: the ones the guard approved, or none when it refused. */
  readonly allowed: ReadonlyArray<NetAddress.IpAddress>
}

/**
 * The verdict for one name and what it resolved to: an allow-listed name passes as a whole, otherwise every address it
 * resolved to must be public (or inside an allow-listed range). Returns the approved addresses too, so a transport can
 * dial exactly what was checked instead of resolving the name a second time.
 */
export const checkAddresses = (options: { readonly host: string; readonly addresses: Resolution; readonly allow: AllowList }): AddressCheck => {
  const host = bareHost(options.host.toLowerCase())
  if (options.addresses._tag === 'Unresolved') return { verdict: blocked(`${host} does not resolve (${options.addresses.reason})`), allowed: [] }
  if (options.allow.hosts.has(host)) return { verdict: allowedVerdict, allowed: options.addresses.addresses }
  const approved: Array<NetAddress.IpAddress> = []
  for (const address of options.addresses.addresses) {
    const reason = allowed(options.allow, address) ? undefined : blockedReason(address)
    if (reason !== undefined) return { verdict: blocked(`${host} resolves to ${NetAddress.formatIp(address)}, ${reason}`), allowed: [] }
    approved.push(address)
  }
  return { verdict: allowedVerdict, allowed: approved }
}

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
    const addresses: Resolution = yield* dns.value.lookup(host).pipe(
      Effect.map(found => ({ _tag: 'Found' as const, addresses: found })),
      Effect.catch(error => Effect.succeed<Resolution>({ _tag: 'Unresolved' as const, reason: error.reason })),
    )

    return checkAddresses({ host, addresses, allow: options.allow }).verdict
  })
