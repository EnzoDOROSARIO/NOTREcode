import type { Participant } from '@maocode/kernel'
import type { Authenticated } from '@maocode/transport'
import { Effect } from 'effect'
import { HttpServerResponse, type HttpServerRequest } from 'effect/http'
import { invalidConfig, type MaocodeConfig } from './config.ts'
import { OwnerTokens } from './owner-token.ts'

/**
 * A loopback server with the `web-auth` built-in off (PP7): the person at this machine opens the page and is in, the way
 * Jupyter, Vite and Docker Desktop's dashboards behave on localhost. The page fetches one credential from
 * `GET /web/local`, minted per server process and never written anywhere, that speaks for the installation's
 * participant. Two guards keep that door on this machine: the server binds loopback only (`refuseRemoteBind`), and every
 * request must name a loopback host and come from a loopback origin (`foreignRequest`), so a page that rebinds its own
 * DNS name to 127.0.0.1 is refused before it reaches any route.
 */
export interface LocalCredential {
  readonly token: string
  readonly participant: Participant
}

const noStore = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' } as const

/** `127.0.0.1:7340` → `127.0.0.1` and `7340`; `[::1]:7340` → `[::1]` and `7340`. */
const splitHost = (host: string): { readonly name: string; readonly port: string } => {
  const close = host.startsWith('[') ? host.indexOf(']') : -1
  const colon = host.indexOf(':', close + 1)
  return colon === -1 ? { name: host, port: '' } : { name: host.slice(0, colon), port: host.slice(colon + 1) }
}

const loopbackOrigin = (origin: string): boolean => {
  if (!URL.canParse(origin)) return false
  const url = new URL(origin)
  return (url.protocol === 'http:' || url.protocol === 'https:') && OwnerTokens.isLoopbackHost(url.hostname)
}

/**
 * Why a server with sign-in off may not bind `host`, or `undefined` when it may: a bind other machines reach would hand
 * every one of them the owner's page.
 */
const remoteBindRefusal = (host: string): { readonly problem: string; readonly hint: string } | undefined =>
  OwnerTokens.isLoopbackHost(host)
    ? undefined
    : {
        problem: `web-auth is off, so binding ${host} would let every machine that reaches it use this installation without signing in`,
        hint: 'Turn sign-in on with `mao plugins enable web-auth`, or serve this machine only with `mao config set server.host 127.0.0.1`.',
      }

export class LocalSignIn {
  /** Sign-in is off when the owner switched `web-auth` off and the page is served (with web-app off there is no page). */
  static readonly off = (config: {
    readonly plugins: { readonly builtin: Readonly<Record<string, { readonly enabled?: boolean | undefined } | undefined>> }
  }): boolean => config.plugins.builtin['web-auth']?.enabled === false && config.plugins.builtin['web-app']?.enabled !== false

  /** `mao serve` says it before booting, and the server again on a live rebind. */
  static readonly remoteBindRefusal = remoteBindRefusal

  static readonly refuseRemoteBind = (config: MaocodeConfig, file: string) => {
    const refusal = remoteBindRefusal(config.server.host)
    return refusal === undefined ? Effect.void : Effect.fail(invalidConfig({ file, ...refusal }))
  }

  /** The credential's transport identity: the installation's participant, so the owner's own authority applies to it. */
  static readonly authenticated = (local: LocalCredential): Authenticated => ({ participant: local.participant, scope: {} })

  /**
   * The DNS-rebinding guard: a request whose `Host` is not a loopback name, or whose `Origin` is another site, was not
   * made by a page this machine opened at its own address. `undefined` lets the request through.
   */
  static readonly foreignRequest = (request: HttpServerRequest.HttpServerRequest, fallbackPort: number): HttpServerResponse.HttpServerResponse | undefined => {
    const host = splitHost(request.headers['host'] ?? '')
    const origin = request.headers['origin']
    if (OwnerTokens.isLoopbackHost(host.name) && (origin === undefined || loopbackOrigin(origin))) return undefined
    // The port the browser reached is this server's, whatever name it used to get here.
    const port = host.port === '' ? String(fallbackPort) : host.port
    return HttpServerResponse.jsonUnsafe(
      {
        error: 'this server signs nobody in, so it only answers pages opened at its own loopback address',
        hint: `Open http://127.0.0.1:${port} or http://localhost:${port} on this machine, or turn sign-in on with \`mao plugins enable web-auth\`.`,
      },
      { status: 403, headers: noStore },
    )
  }

  /** `GET /web/local`: the page's credential, read by the page's own script; another site's script is refused above. */
  static readonly session = (local: LocalCredential): HttpServerResponse.HttpServerResponse =>
    HttpServerResponse.jsonUnsafe(
      { token: local.token, participant: { id: local.participant.id, kind: local.participant.kind } },
      { status: 200, headers: noStore },
    )

  /**
   * `GET /web/local` on a server where browsers sign in: nothing here, said without an error status, so the page's probe
   * leaves no failed request in its console before it shows the sign-in screen.
   */
  static readonly none = (): HttpServerResponse.HttpServerResponse => HttpServerResponse.empty({ status: 204, headers: noStore })

  /** 256 random bits, hex: as strong as a minted owner token, and gone with the process. */
  static readonly mintToken = (): string => [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
