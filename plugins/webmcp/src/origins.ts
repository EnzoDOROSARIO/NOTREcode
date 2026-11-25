/**
 * Whether `origin` (as `location.origin` gives it: `scheme://host[:port]`) matches one of the patterns. A pattern is
 * an exact origin, or one ending in `:*` for any port of that scheme and host, including the scheme's default port.
 */
export const originAllowed = (options: { readonly origin: string; readonly patterns: ReadonlyArray<string> }): boolean => {
  const parsed = parseOrigin(options.origin)
  if (parsed === undefined) return false
  return options.patterns.some(pattern => {
    if (!pattern.endsWith(':*')) return pattern === parsed.origin
    return pattern.slice(0, -2) === `${parsed.scheme}//${parsed.host}`
  })
}

const parseOrigin = (origin: string): { readonly origin: string; readonly scheme: string; readonly host: string } | undefined => {
  if (!URL.canParse(origin)) return undefined
  const url = new URL(origin)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  // WHATWG keeps the brackets of an IPv6 hostname (`[::1]`), as the patterns write it.
  return { origin: url.origin, scheme: url.protocol, host: url.hostname }
}
