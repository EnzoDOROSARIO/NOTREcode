/**
 * The push endpoints notrecode may talk to. A subscription's endpoint is a capability URL that the server later POSTs to,
 * so an arbitrary endpoint is a server-side request forgery: it could aim the installation at a cloud metadata service
 * or anything else on its network. Only the four browser push services are accepted by default; tests and a
 * self-hosted push service list their origin in `inbox.webPush.allowedEndpoints`.
 */
const pushServiceHost = /(^|\.)(fcm\.googleapis\.com|push\.apple\.com|notify\.windows\.com|push\.services\.mozilla\.com)$/

const parse = (endpoint: string): URL | undefined => {
  try {
    return new URL(endpoint)
  } catch {
    return undefined
  }
}

/** `scheme://host[:port]` of an endpoint or allowlist entry; `undefined` for anything that is not a URL. */
export const endpointOrigin = (endpoint: string): string | undefined => parse(endpoint)?.origin

export interface EndpointCheck {
  readonly endpoint: string
  /** Origins allowed on top of the browser push services, such as a local test server or a self-hosted one. */
  readonly allowed?: ReadonlyArray<string> | undefined
}

/**
 * Whether one endpoint may be stored and POSTed to: `https` to a browser push service, or any scheme on an origin the
 * installation lists. Checked when a subscription arrives and again before every send, so tightening the list stops
 * sends to subscriptions stored earlier.
 */
export const endpointAllowed = (input: EndpointCheck): boolean => {
  const url = parse(input.endpoint)
  if (url === undefined) return false
  const listed = (input.allowed ?? []).some(entry => endpointOrigin(entry) === url.origin)
  if (listed) return true
  return url.protocol === 'https:' && pushServiceHost.test(url.hostname)
}
