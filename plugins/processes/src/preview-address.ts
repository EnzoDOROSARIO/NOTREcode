/**
 * What address the preview panel loads, decided without the network: the probe (`processes.probe`) and the panel's
 * address bar read a typed address the same way, and the panel knows from the page alone when a frame cannot work.
 *
 * Two failure modes of DSH's Browser tab are decided here (`<dshfiles>/plugins/@dshfiles/preview`, `remote-reach.ts`):
 * a `localhost` address opened from a page reached over the network loads the viewer's machine, and an `http` dev server
 * framed in an `https` page is blocked as mixed content and looks like a dead page.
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

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

const isLoopback = (hostname: string) => loopbackHosts.has(hostname) || hostname.endsWith('.localhost')

/** The page the panel is drawn in: what decides where `localhost` is and whether an `http` frame may load. */
export interface PreviewPage {
  readonly protocol: string
  readonly hostname: string
  readonly origin: string
}

/**
 * The address a typed one means for this page: `localhost` is the server's machine, which is the page's own host when
 * the page was reached over the network (the processes run beside the server). `undefined`: not a web address.
 */
const reach = (options: { readonly input: string; readonly page: PreviewPage }): string | undefined => {
  const url = normalize(options.input)
  if (url === undefined) return undefined
  const parsed = new URL(url)
  if (!isLoopback(parsed.hostname) || options.page.hostname === '' || isLoopback(options.page.hostname)) return url
  parsed.hostname = options.page.hostname
  return parsed.href
}

/** A dev server on `port` of the server's machine, as this page reaches it. */
const serverUrl = (options: { readonly port: number; readonly page: PreviewPage }) => reach({ input: `localhost:${options.port}`, page: options.page }) ?? ''

/**
 * The same address on this machine's loopback: what the server-side probe asks when an address on another hostname
 * does not answer, to tell a dead server from one bound only to 127.0.0.1. `undefined` when it already is loopback.
 */
const loopbackUrl = (url: string): string | undefined => {
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (!webProtocols.has(parsed.protocol) || isLoopback(parsed.hostname)) return undefined
  parsed.hostname = 'localhost'
  return parsed.href
}

/** Why a frame of `url` cannot work in this page before anyone asks the network: mixed content, or nothing. */
const blocked = (options: { readonly url: string; readonly page: PreviewPage }): 'mixed' | undefined =>
  options.page.protocol === 'https:' && new URL(options.url).protocol === 'http:' ? 'mixed' : undefined

/** The host and port a tab title names (`localhost:5173`). */
const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : '')

export class PreviewAddress {
  static readonly normalize = normalize
  static readonly reach = reach
  static readonly serverUrl = serverUrl
  static readonly loopbackUrl = loopbackUrl
  static readonly blocked = blocked
  static readonly hostOf = hostOf
  /** Same origin as the page: framed without `allow-same-origin`, so the page's own storage stays out of its reach. */
  static readonly sameOrigin = (options: { readonly url: string; readonly page: PreviewPage }) =>
    hostOf(options.url) !== '' && new URL(options.url).origin === options.page.origin
}
