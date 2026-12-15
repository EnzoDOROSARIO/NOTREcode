import type { HostAddress } from '@notrecode/host'

/**
 * The origins this installation itself serves, so a page hosted by it registers tools without an opt-in: the transport's
 * bound address (`server.host:server.port`, `notre serve`'s URL), the LAN addresses a wildcard bind is reachable at, and
 * `plugins.builtin.federation.config.publicUrl` when set. Those pages are ours; any other origin (another machine's UI, a hosted build, a LAN
 * address this installation does not bind) still needs `webmcp.origins`.
 *
 * Pure data in, patterns out: the plugin reads the settings (`config.resolve`) and the interfaces (`Host`) and calls this,
 * so the rule is tested without a server.
 */
export interface ServedOriginsInput {
  /** `server.host`: the address `notre serve` binds. A wildcard (`0.0.0.0`, `::`) means every local interface. */
  readonly host: string | undefined
  /** `server.port`: the port `notre serve` binds. `0` picks one at runtime, which this cannot know: no pattern then. */
  readonly port: number | undefined
  /** `plugins.builtin.federation.config.publicUrl`: the URL peers reach this installation at (http or https), when configured. */
  readonly publicUrl: string | undefined
  /** The machine's interface addresses (`Host.networkAddresses`), read only for a wildcard bind. */
  readonly addresses: ReadonlyArray<HostAddress>
}

/** The bind addresses that mean "every interface": a page may reach this installation at any of them. */
const wildcardHosts: ReadonlyArray<string> = ['', '0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0']

export const isWildcardHost = (host: string) => wildcardHosts.includes(host)

/** `http://<host>:<port>` as a browser writes the origin, IPv6 hosts bracketed; `undefined` when it is not one. */
const httpOrigin = (host: string, port: number): string | undefined => {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (bare === '') return undefined
  try {
    const url = new URL(`http://${bare.includes(':') ? `[${bare}]` : bare}:${port}`)
    return url.origin
  } catch {
    return undefined
  }
}

/** The origin of an http(s) URL, `undefined` for another scheme (a relay URL is no page origin). */
const pageOrigin = (url: string): string | undefined => {
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  return parsed.origin
}

export const servedOriginPatterns = (input: ServedOriginsInput): ReadonlyArray<string> => {
  const found: Array<string> = []
  const port = input.port
  const servePort = port !== undefined && Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined
  if (servePort !== undefined && input.host !== undefined) {
    if (isWildcardHost(input.host)) {
      // The wildcard address itself is never a page origin: the browser opened one interface's address.
      for (const address of input.addresses) {
        if (address.internal) continue
        const origin = httpOrigin(address.address, servePort)
        if (origin !== undefined) found.push(origin)
      }
    } else {
      const origin = httpOrigin(input.host, servePort)
      if (origin !== undefined) found.push(origin)
    }
  }
  if (input.publicUrl !== undefined) {
    const origin = pageOrigin(input.publicUrl)
    if (origin !== undefined) found.push(origin)
  }
  return [...new Set(found)]
}
