/**
 * The local setup bridge's session: `mao setup --web` prints a URL whose fragment carries a one-use bootstrap token, the
 * page exchanges it for a session cookie plus a CSRF token, and every later call needs both. The fragment never leaves
 * the browser (no request line, no Referer, no log), so the capability that allows writes is not in the tab's history
 * or in this process's output.
 *
 * Pure, so the refusal rules are unit-testable without a socket: the caller passes the clock and a random source.
 */
const setupCookieName = 'maocode_setup_session'
const setupCsrfHeader = 'x-maocode-csrf'
/** Long enough to finish a setup pass, short enough that a forgotten tab stops being a capability. */
const setupSessionTtlMs = 30 * 60_000
/** The largest body any setup route accepts: a pasted key and a config document, nothing near a file upload. */
const setupBodyLimit = 8 * 1024

/** Why a request may not touch the bridge: the status, what was refused, and the one thing the person can do. */
export interface SetupRefusal {
  readonly status: number
  readonly error: string
  readonly hint: string
}

interface SetupSession {
  /** The cookie value; the raw token only this process and this browser hold. */
  readonly value: string
  /** The token every non-GET call must repeat in `x-maocode-csrf`; kept in the page's memory, never a cookie. */
  readonly csrf: string
  readonly expiresAt: number
}

interface SetupRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly now: number
}

/** What the exchange answers: the session, or why it refused. */
type SetupExchange = { readonly ok: true; readonly session: SetupSession } | { readonly ok: false; readonly refusal: SetupRefusal }

/** The route that trades the printed fragment for a session; the guard's bootstrap exception names exactly this one. */
const setupExchangeRoute = '/api/setup/session'

export interface SetupBridge {
  readonly port: number
  /** Printed as the URL fragment: one use, then only the cookie the exchange set works. */
  readonly bootstrap: () => string
  readonly session: () => SetupSession | undefined
  readonly guard: (request: SetupRequest) => SetupRefusal | undefined
  /** One use, only for the exchange route: a replay finds no bootstrap left. */
  readonly exchange: (options: { readonly bootstrap: string }) => SetupExchange
  /** When the printed link and the session stop working: the process closes itself then, not later. */
  readonly expiresAt: number
  /** Finishing, Ctrl+C or the idle timeout: the cookie value stops working and the page must start again. */
  readonly revoke: () => void
  /** A `Set-Cookie` value for the session, or one that clears it when `session` is undefined. */
  readonly cookieHeader: (session: SetupSession | undefined) => string
}

const refusal = (status: number, error: string, hint: string): SetupRefusal => ({ status, error, hint })

/** Equal-time comparison, so a token cannot be guessed byte by byte from response times. */
const sameToken = (left: string, right: string) => {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

const randomToken = (options: { readonly bytes: number }) =>
  [...crypto.getRandomValues(new Uint8Array(options.bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('')

const pathOf = (url: string) => url.split('?')[0]?.split('#')[0] ?? ''

const cookieOf = (header: string | undefined) => header?.match(new RegExp(`(?:^|; )${setupCookieName}=([^;]+)`))?.[1] ?? ''

/**
 * The session a browser may use: the cookie it presents, the CSRF token the page repeats, and no expiry passed. The
 * cookie is `HttpOnly; SameSite=Strict; Path=/`: another origin's script cannot read it and the browser does not send it
 * cross-site. `Secure` is deliberately absent: loopback http would drop the cookie, and the session with it.
 */
export const makeSetupBridge = (options: {
  readonly port: number
  readonly now: () => number
  readonly ttlMs?: number
  readonly random?: (bytes: number) => string
}): SetupBridge => {
  const ttlMs = options.ttlMs ?? setupSessionTtlMs
  const expiresAt = options.now() + ttlMs
  const random = options.random ?? ((bytes: number) => randomToken({ bytes }))
  let bootstrap: string | undefined = random(24)
  let session: SetupSession | undefined

  const guard = (request: SetupRequest): SetupRefusal | undefined => {
    const host = request.headers['host'] ?? ''
    const loopback = [`127.0.0.1:${options.port}`, `localhost:${options.port}`]
    if (!loopback.includes(host))
      return refusal(
        403,
        `refused Host ${host === '' ? '(none)' : host}`,
        `Open the URL mao setup --web printed (it binds 127.0.0.1:${options.port}); another name could be a DNS-rebinding page.`,
      )
    const origin = request.headers['origin']
    if (origin !== undefined && origin !== `http://${host}`)
      return refusal(403, `refused Origin ${origin}`, 'Only the setup page this command serves may call it.')
    const write = request.method !== 'GET' && request.method !== 'HEAD'
    if (write && origin === undefined)
      return refusal(403, 'refused a write without an Origin', 'Use the setup page in a browser; a form or a script without Origin is not it.')
    const bodyWrite = request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH'
    // A form post needs no preflight and carries a simple content type, so requiring JSON closes that CSRF hole even
    // though the Origin rule above already refuses another site. A bodyless DELETE has no content to type.
    if (bodyWrite && !(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json'))
      return refusal(415, 'refused a write that is not JSON', 'The setup page sends application/json; reload it and try again.')
    // A body of unknown length cannot be bounded, so a request that carries one must declare it.
    const length = request.headers['content-length']
    if (bodyWrite && length === undefined)
      return refusal(411, 'refused a write with no content-length', 'The setup page declares its body length; reload it and try again.')
    const declared = Number(length ?? '0')
    if (!Number.isFinite(declared)) return refusal(400, 'refused a write with a content-length that is not a number', 'Reload the setup page and try again.')
    if (declared > setupBodyLimit) return refusal(413, `refused a ${declared}-byte body`, `A setup request carries at most ${setupBodyLimit} bytes.`)
    const path = pathOf(request.url)
    if (!path.startsWith('/api/setup/')) return refusal(404, `no ${request.method} ${path}`, 'The setup page is static; its API lives under /api/setup/.')
    // Only the exchange needs no session: it is what creates one. DELETE on the same route ends the session and is a
    // write like any other, so it falls through to the session and CSRF checks below.
    if (path === setupExchangeRoute && request.method === 'POST') return undefined
    if (session === undefined) return refusal(401, 'no setup session', 'Open the URL mao setup --web printed; the page exchanges its fragment for a session.')
    if (session.expiresAt <= request.now) {
      session = undefined
      bootstrap = undefined
      return refusal(401, 'the setup session expired', 'Restart mao setup --web: the URL it prints starts a fresh session.')
    }
    if (!sameToken(cookieOf(request.headers['cookie']), session.value))
      return refusal(401, 'missing or wrong setup session cookie', 'Open the URL mao setup --web printed, from this browser.')
    if (!sameToken(request.headers[setupCsrfHeader] ?? '', session.csrf))
      return refusal(403, 'missing or wrong CSRF token', 'The setup page repeats the token the exchange answered; reload it and try again.')
    return undefined
  }

  return {
    port: options.port,
    bootstrap: () => bootstrap ?? '',
    session: () => session,
    expiresAt,
    guard,
    exchange: input => {
      if (bootstrap === undefined)
        return {
          ok: false,
          refusal: refusal(410, 'that bootstrap token was already used', 'Restart mao setup --web to print a new URL, or reload the one you have.'),
        }
      if (options.now() >= expiresAt) {
        bootstrap = undefined
        return { ok: false, refusal: refusal(410, 'the setup link expired', 'Restart mao setup --web: the URL it prints starts a fresh session.') }
      }
      if (!sameToken(input.bootstrap, bootstrap))
        return { ok: false, refusal: refusal(403, 'wrong bootstrap token', 'Open the exact URL mao setup --web printed; it is printed once, in the fragment.') }
      bootstrap = undefined
      session = { value: random(32), csrf: random(32), expiresAt: options.now() + ttlMs }
      return { ok: true, session }
    },
    revoke: () => {
      session = undefined
      bootstrap = undefined
    },
    cookieHeader: current =>
      current === undefined
        ? `${setupCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
        : `${setupCookieName}=${current.value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(ttlMs / 1000)}`,
  }
}
