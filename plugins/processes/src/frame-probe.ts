import { contribute } from '@maocode/kernel'
import { Duration, Effect, Option } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { type FrameProbe, processesProbe, ProcessRequestInvalid } from './contracts.ts'

/**
 * Whether the preview panel may frame an address (`processes.probe`). An iframe never learns why a cross-origin page
 * stayed out: the browser draws its own grey page and `load` still fires, so a page that refuses framing looks like a
 * stopped dev server. DSH's Browser tab ran into exactly that and answered it with a probe cached for 60 s that the
 * first click could still miss (`~/dev/dshfiles/plugins/@dshfiles/preview`, `embed-policy.ts`). Here the panel asks
 * before every address it loads, and the answer reads the page's own origin, so a `frame-ancestors` list that names it
 * is honoured instead of refused.
 */

const webProtocols = new Set(['http:', 'https:'])

/** A bare `localhost:5173` reads as http, as a browser's address bar does; credentials and other schemes are refused. */
const normalize = (input: string): string | undefined => {
  const raw = input.trim()
  if (raw === '') return undefined
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `http://${raw}`
  if (!URL.canParse(candidate)) return undefined
  const parsed = new URL(candidate)
  if (!webProtocols.has(parsed.protocol) || parsed.username !== '' || parsed.password !== '') return undefined
  return parsed.href
}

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

/** The pure half of the probe, for the panel's tests and anyone deciding from headers they already have. */
export class FramePolicy {
  static readonly normalize = normalize
  static readonly refusal = refusal
}

const probeTimeout = Duration.seconds(3)

/** One GET, headers only (the body is never read and the request's scope closes it), no cookies, redirects followed. */
const probe = (client: HttpClient.HttpClient) => (input: typeof processesProbe.Input.Type) =>
  Effect.gen(function* () {
    const url = normalize(input.url)
    if (url === undefined)
      return yield* new ProcessRequestInvalid({
        message: `${input.url} is not a web address`,
        hint: 'Give an http(s) address without a user name or password, such as localhost:5173.',
      })
    const answered = yield* Effect.scoped(
      HttpClient.withScope(client)
        .execute(HttpClientRequest.get(url))
        .pipe(Effect.map(response => ({ status: response.status, headers: response.headers }))),
    ).pipe(Effect.timeoutOption(probeTimeout), Effect.option, Effect.map(Option.flatten))
    if (Option.isNone(answered)) return { url, verdict: 'unreachable', status: null, detail: '' } satisfies FrameProbe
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

/** The probe's client: the platform's `fetch`, which every runtime maocode targets has. */
export const frameProbeClient = HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
