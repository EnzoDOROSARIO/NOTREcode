import type { HttpAgentOptions } from '@effect/platform-node/NodeHttpClient'
import { Effect, Exit } from 'effect'
import { Dns, NetAddress } from 'effect/net'
import { type AllowList, checkAddresses, type Resolution } from './address-guard.ts'

/**
 * The SSRF guard resolves a name, then the transport resolves it again to connect, so a name that answers a public
 * address to the guard and a private one to the dial reaches the private address. On a host with a resolver, the fetch
 * client is built with this `lookup`: it resolves through the same `Dns` service the guard used, applies the same
 * verdicts, and answers with an address the guard approved. The URL keeps the host name, so the `Host` header and TLS
 * SNI hold the name the guard checked and the certificate is validated against.
 */

/** Node's resolver hook: one address and its family, or every address when the caller asks for `all`. */
export type NodeLookup = NonNullable<HttpAgentOptions['lookup']>

const familyNumber = (address: NetAddress.IpAddress) => (NetAddress.isIpv4Address(address) ? 4 : 6)

/** `net` passes `4`, `6` or `0` (a string form is allowed too); anything but a single family accepts both. */
const wantedFamily = (family: number | 'IPv4' | 'IPv6' | undefined): NetAddress.IpFamily | undefined =>
  family === 4 || family === 'IPv4' ? 'IPv4' : family === 6 || family === 'IPv6' ? 'IPv6' : undefined

const resolve = (dns: Dns.Dns['Service'], hostname: string): Effect.Effect<Resolution> =>
  dns.lookup(hostname).pipe(
    Effect.map(found => ({ _tag: 'Found' as const, addresses: found })),
    Effect.catch(error => Effect.succeed<Resolution>({ _tag: 'Unresolved' as const, reason: error.reason })),
  )

/**
 * `net`'s `lookup` hook, guarded. It fails closed: an unresolvable name, a blocked address or a defect all answer the
 * socket with an error instead of a connection, so a rebinding resolver cannot introduce an address nobody checked.
 *
 * **Gotchas**
 *
 * `net` takes an asynchronous answer (that is what `dns.lookup` itself does), so the fiber `Effect.runCallback` starts
 * is enough; it is never interrupted, because a socket has no way to cancel a lookup.
 */
export const guardedLookup =
  (options: { readonly allow: AllowList; readonly dns: Dns.Dns['Service'] }): NodeLookup =>
  (hostname, request, callback) =>
    Effect.runCallback(resolve(options.dns, hostname), {
      onExit: exit => {
        if (Exit.isFailure(exit)) return callback(new Error(`the address guard could not resolve ${hostname}`), '')
        const checked = checkAddresses({ host: hostname, addresses: exit.value, allow: options.allow })
        if (checked.verdict._tag === 'Blocked') return callback(new Error(`refused to connect to ${hostname}: ${checked.verdict.reason}`), '')
        const family = wantedFamily(request.family)
        const dialable = family === undefined ? checked.allowed : checked.allowed.filter(address => NetAddress.isFamily(address, family))
        const [first] = dialable
        if (first === undefined) return callback(new Error(`${hostname} has no approved ${family ?? 'usable'} address`), '')
        // Node 24 dials every candidate at once (`autoSelectFamily`) and asks for `all`; a single-family socket asks for one.
        if (request.all === true)
          return callback(
            null,
            dialable.map(address => ({ address: NetAddress.formatIp(address), family: familyNumber(address) })),
          )
        callback(null, NetAddress.formatIp(first), familyNumber(first))
      },
    })
