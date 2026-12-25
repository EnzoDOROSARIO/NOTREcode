import type { KeyGrant } from './shapes.ts'

/** What a person may allow and what a request must match. Pure, so each rule is one line to read. */

const ipHost = /^(?:\[.*\]|\d{1,3}(?:\.\d{1,3}){3})$/u
/** Headers that steer the connection rather than sign in. */
const connectionHeaders = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'accept', 'accept-encoding', 'content-type'])

const parsed = (text: string) => (URL.canParse(text) ? new URL(text) : null)

/** Why a grant cannot be added, or null. */
export const grantFault = (grant: KeyGrant): string | null => {
  const url = parsed(grant.origin)
  if (url === null || url.protocol !== 'https:' || url.origin !== grant.origin)
    return 'the origin must look like https://api.example.com, with nothing after the host'
  if (ipHost.test(url.hostname)) return 'the origin must name a host, not an IP address'
  if (!/^[a-z][a-z0-9-]*$/u.test(grant.header) || connectionHeaders.has(grant.header))
    return 'the header must be a sign-in header in lower case, such as authorization'
  if (!/^[\x20-\x7e]*$/u.test(grant.prefix)) return 'the text before the key must be plain characters'
  const bad = grant.paths.find(path => pathFault(path) !== null || path.split('/').some(segment => segment.includes('*') && segment !== '*'))

  return bad === undefined ? null : `the path ${bad} must start with / and use * only for one whole segment`
}

/** A path two programs could read differently is refused: an encoded slash, dot or percent sign, or an empty segment. */
const pathFault = (path: string): string | null => {
  if (!path.startsWith('/')) return 'the path must start with /'
  if (path.includes('//') || /%(?:2f|5c|2e|25|00)/iu.test(path)) return 'the path has an encoded or doubled separator'

  return null
}

const pathMatches = (pattern: string, path: string) => {
  const wanted = pattern.split('/')
  const given = path.split('/')

  return wanted.length === given.length && wanted.every((segment, index) => (segment === '*' ? given[index] !== '' : segment === given[index]))
}

/** Why the key's list does not cover this request, or null. */
export const requestFault = (grant: KeyGrant, request: { readonly method: string; readonly url: string }): string | null => {
  const url = parsed(request.url)
  // Only the written-out form passes: `/a/../b`, a backslash, a sign-in part or an odd host spelling all change on parsing.
  if (url === null || url.href !== request.url || url.username !== '' || url.password !== '' || url.hash !== '')
    return 'the address is not written in its plain form'
  if (url.origin !== grant.origin) return 'this key is not for that place'
  if (!grant.methods.some(method => method === request.method)) return `this key does not allow ${request.method}`

  return pathFault(url.pathname) ?? (grant.paths.some(pattern => pathMatches(pattern, url.pathname)) ? null : 'this key does not allow that path')
}
