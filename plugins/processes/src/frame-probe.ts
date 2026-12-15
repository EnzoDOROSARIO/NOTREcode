import { contribute } from '@notrecode/kernel/contribution'
import { Duration, Effect, Option } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { type FrameProbe, processesProbe, ProcessRequestInvalid } from './contracts.ts'
import { PreviewAddress } from './preview-address.ts'

/**
 * Whether the preview panel may frame an address (`processes.probe`). An iframe never learns why a cross-origin page
 * stayed out: the browser draws its own grey page and `load` still fires, so a page that refuses framing looks like a
 * stopped dev server. DSH's Browser tab ran into exactly that and answered it with a probe cached for 60 s that the
 * first click could still miss (`<dshfiles>/plugins/@dshfiles/preview`, `embed-policy.ts`). Here the panel asks
 * before every address it loads, and the answer reads the page's own origin, so a `frame-ancestors` list that names it
 * is honoured instead of refused.
 */

const webProtocols = new Set(['http:', 'https:'])

const defaultPort = (protocol: string) => (protocol === 'https:' ? '443' : '80')

/** Whether one CSP source expression (`'self'`, `*`, `https:`, `*.example.com:*`) names the framing page's origin. */
const sourceMatches = (source: string, page: URL, target: URL): boolean => {
  const token = source.toLowerCase()
  if (token === "'self'") return page.origin === target.origin
  if (token === '*') return webProtocols.has(page.protocol)
  if (/^[a-z][a-z0-9+.-]*:$/u.test(token)) return page.protocol === token || (token === 'http:' && page.protocol === 'https:')
  const match = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*\.)?([^:/]+|\*)(?::(\d+|\*))?(?:\/.*)?$/u.exec(token)
  if (match === null) return false
  const [, scheme, wildcard, host = '', port] = match
  if (scheme !== undefined && `${scheme}:` !== page.protocol) return false
  const hostname = page.hostname.toLowerCase()
  const hostMatches = host === '*' || (wildcard === undefined ? hostname === host : hostname.endsWith(`.${host}`))
  const pagePort = page.port === '' ? defaultPort(page.protocol) : page.port
  const portMatches = port === '*' || (port ?? defaultPort(scheme === undefined ? page.protocol : `${scheme}:`)) === pagePort
  return hostMatches && portMatches
}

/**
 * The header that refuses the page at `origin` a frame of `url`, or `''` when nothing does. A `frame-ancestors`
 * directive outranks `X-Frame-Options` (CSP 3 §6.4.2); every policy that has one must name the page. An unknown page
 * origin is refused by anything narrower than `*`.
 */
const refusal = (options: {
  readonly url: string
  readonly origin: string | undefined
  readonly xFrameOptions: string | undefined
  readonly contentSecurityPolicy: string | undefined
}): string => {
  const target = new URL(options.url)
  const page = options.origin !== undefined && URL.canParse(options.origin) ? new URL(options.origin) : undefined
  const ancestors = (options.contentSecurityPolicy ?? '')
    .split(',')
    .flatMap(policy => policy.split(';').map(directive => directive.trim().split(/\s+/u)))
    .filter(([name]) => name?.toLowerCase() === 'frame-ancestors')
    .map(([, ...sources]) => sources)
  if (ancestors.length > 0) {
    const refused = ancestors.find(sources => page === undefined || !sources.some(source => sourceMatches(source, page, target)))
    return refused === undefined ? '' : `Content-Security-Policy: frame-ancestors ${refused.join(' ') || "'none'"}`
  }
  const xFrameOptions = options.xFrameOptions?.trim().toLowerCase() ?? ''
  if (xFrameOptions === '' || xFrameOptions === 'allowall') return ''
  if (xFrameOptions === 'sameorigin' && page?.origin === target.origin) return ''
  return `X-Frame-Options: ${xFrameOptions}`
}

/** The words a person gets when the server answers `url`'s port on loopback only: the listener is bound to 127.0.0.1. */
const loopbackOnlyHint = (url: string): string => {
  const parsed = new URL(url)
  const port = parsed.port === '' ? defaultPort(parsed.protocol) : parsed.port
  return `${parsed.hostname}:${port} answers nothing, but localhost:${port} answers on this machine: the dev server listens only on its loopback. Start it on every interface (vite --host 0.0.0.0, next dev -H 0.0.0.0), or expose the loopback port with the portals plugin (notre portals open <thread> --port ${port}).`
}

/** The pure half of the probe, for the panel's tests and anyone deciding from headers they already have. */
export class FramePolicy {
  static readonly refusal = refusal
  static readonly loopbackOnlyHint = loopbackOnlyHint
}

const probeTimeout = Duration.seconds(3)

/** One GET, headers only (the body is never read and the request's scope closes it), no cookies, redirects followed. */
const attempt = (client: HttpClient.HttpClient, url: string) =>
  Effect.scoped(
    HttpClient.withScope(client)
      .execute(HttpClientRequest.get(url))
      .pipe(Effect.map(response => ({ status: response.status, headers: response.headers }))),
  ).pipe(Effect.timeoutOption(probeTimeout), Effect.option, Effect.map(Option.flatten))

/**
 * Why the address answered nothing: when the server itself reaches the same port on loopback, the dev server is bound
 * to 127.0.0.1 only and a page on another host can never load it. Only an address on the framing page's own host can be
 * a `localhost` the panel rewrote, so an unrelated unreachable site on a standard port is never given this hint.
 */
const loopbackHint = Effect.fn('preview loopback hint')(function* (
  client: HttpClient.HttpClient,
  input: { readonly url: string; readonly origin: string | undefined },
) {
  if (input.origin === undefined || !URL.canParse(input.origin)) return undefined
  if (new URL(input.origin).hostname !== new URL(input.url).hostname) return undefined
  const loopback = PreviewAddress.loopbackUrl(input.url)
  if (loopback === undefined) return undefined
  const answered = yield* attempt(client, loopback)

  return Option.isNone(answered) ? undefined : loopbackOnlyHint(input.url)
})

/** One GET, headers only, from the server; `unreachable` carries the loopback-only hint when the server sees the port. */
const probe = (client: HttpClient.HttpClient) => (input: typeof processesProbe.input.Type) =>
  Effect.gen(function* () {
    const url = PreviewAddress.normalize(input.url)
    if (url === undefined)
      return yield* new ProcessRequestInvalid({
        message: `${input.url} is not a web address`,
        hint: 'Give an http(s) address without a user name or password, such as localhost:5173.',
      })
    const answered = yield* attempt(client, url)

    if (Option.isNone(answered)) {
      const hint = yield* loopbackHint(client, { url, origin: input.origin })
      return {
        url,
        verdict: 'unreachable',
        status: null,
        detail: '',
        ...(hint === undefined ? {} : { hint }),
      } satisfies FrameProbe
    }
    const detail = refusal({
      url,
      origin: input.origin,
      xFrameOptions: answered.value.headers['x-frame-options'],
      contentSecurityPolicy: answered.value.headers['content-security-policy'],
    })

    return { url, verdict: detail === '' ? 'open' : 'refused', status: answered.value.status, detail } satisfies FrameProbe
  }).pipe(Effect.withSpan('preview probe'))

/** `processes.probe` on the platform's `fetch`: the server asks, so a loopback address means the server's machine. */
export const frameProbeContribution = (http: HttpClient.HttpClient) =>
  contribute(processesProbe).impl({
    name: 'fetch',
    strength: 'default',
    run: input => probe(http)(input),
  })

/** The probe's client: the platform's `fetch`, which every runtime notrecode targets has. */
export const frameProbeClient = HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
