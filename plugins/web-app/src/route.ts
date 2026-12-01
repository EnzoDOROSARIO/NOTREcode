import { CurrentInvocation, type Invocation, type InvokeError, type KernelShape } from '@maocode/kernel'
import { Effect, Option, type PlatformError, Schema } from 'effect'
import { type HttpServerError, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { corruptAsset, type WebAsset, type WebAssets, type WebAssetsFailure } from './assets-source.ts'
import { webRedeem, webRequestAccess, webRequestStatus } from './contracts.ts'

/**
 * `GET /` and `/assets/*` serve the web UI the server itself built. `POST /web/login` trades a one-time code for a
 * browser session token, `POST /web/request` asks the owner to sign this browser in, and `POST /web/request/status`
 * polls that request and receives the session token once the owner approves. The route is transport only: the logic is
 * `web.redeem`, `web.requestAccess` and `web.requestStatus`, invoked as services.
 */

export interface WebAppRouteOptions {
  readonly kernel: KernelShape
  /** The UI's assets, resolved from the loader the server built in its setup (`cachedWebAssets`), never read per request. */
  readonly assets: Effect.Effect<Option.Option<WebAssets>, PlatformError.PlatformError | WebAssetsFailure>
  /**
   * Reads one plugin UI file for a frame route, through `ui.module` (the server's own embedded plugin folders); `null`
   * when the file is not served, so a missing frame is a 404 instead of a 500.
   */
  readonly readUiFile?: (input: { readonly plugin: string; readonly path: string }) => Effect.Effect<PluginUiFile | null, unknown>
}

/** One file a plugin's `ui/` folder serves to a frame: its source and the type the route sends it as. */
interface PluginUiFile {
  readonly source: string
  readonly contentType: 'text/html' | 'text/javascript' | 'text/css'
}

/** The page may only run its own bundle and talk to its own origin; a fragment-delivered code never reaches a `Referer`. */
const pageSecurityHeaders = {
  // `data:` scripts are the plugin UI modules (`docklayout/sources.ts` imports each plugin's own code as a data: module),
  // which a served page has no build step to serve from a path. `default-src` still refuses every other scheme.
  'content-security-policy':
    "default-src 'self'; script-src 'self' data:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const

const noStore = { ...pageSecurityHeaders, 'cache-control': 'no-store' } as const

/**
 * A plugin frame is its own document: an opaque sandbox origin, its own served script, inline styles, no network, and
 * only this served page may embed it. It never inherits the page's policy (which refuses the inline script a frame used
 * to carry), and it never widens the page's own either.
 */
const frameSecurityHeaders = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
} as const

const loginBody = Schema.Struct({ code: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)) })
const requestBody = Schema.Struct({ name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))) })
const statusBody = Schema.Struct({ requestId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)) })
const maxLoginBodyBytes = 1024
const serviceInvocation: Invocation = { participant: { id: 'web-login', kind: 'service' }, scope: {}, correlationId: 'web-login' }

const buildCommand = 'node apps/web/src/build.ts'

const buildPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>maocode web UI</title></head>
<body style="font-family: ui-monospace, monospace; max-width: 40rem; margin: 4rem auto; line-height: 1.5">
<h1>The web UI is not built</h1>
<p>This checkout serves the UI from <code>apps/web/dist</code>, and that directory is missing.</p>
<p>Build it: <code>${buildCommand}</code></p>
<p>A binary carries the UI already: rebuild it with <code>node apps/cli/build.ts</code> if this server is a compiled <code>mao</code>.</p>
</body></html>`

const contentTypes = new Map<string, string>([
  ['html', 'text/html; charset=utf-8'],
  ['js', 'text/javascript; charset=utf-8'],
  ['mjs', 'text/javascript; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'],
  ['json', 'application/json'],
  ['map', 'application/json'],
  ['webmanifest', 'application/manifest+json'],
  ['txt', 'text/plain; charset=utf-8'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['svg', 'image/svg+xml'],
  ['ico', 'image/x-icon'],
  ['woff', 'font/woff'],
  ['woff2', 'font/woff2'],
  ['ttf', 'font/ttf'],
  ['wasm', 'application/wasm'],
])

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

const contentTypeOf = (path: string): string =>
  contentTypes.get(
    lastSegment(path)
      .slice(lastSegment(path).lastIndexOf('.') + 1)
      .toLowerCase(),
  ) ?? 'application/octet-stream'

/**
 * The request path, decoded once. `null` when it is not a path this app may serve: a malformed escape, a backslash or a
 * `.`/`..` segment (a traversal a browser-side URL parser would not have normalized, like `/..%2fetc/passwd`).
 */
const servePathOf = (request: HttpServerRequest.HttpServerRequest): string | null => {
  const [raw = '/'] = request.url.split('?')
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (!decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0')) return null
  if (decoded.split('/').some(segment => segment === '.' || segment === '..')) return null
  return decoded
}

const acceptsGzip = (request: HttpServerRequest.HttpServerRequest): boolean => (request.headers['accept-encoding'] ?? '').includes('gzip')

/** A stream that rejects instead of throwing: a corrupt asset is the build's failure, never a defect of the server. */
const gunzip = (path: string, bytes: Uint8Array): Effect.Effect<Uint8Array, WebAssetsFailure> =>
  Effect.tryPromise({
    try: () => new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
    catch: cause => corruptAsset(`the built file ${path} is not gzip: ${String(cause)}`),
  }).pipe(Effect.map(buffer => new Uint8Array(buffer)))

interface Answer {
  readonly status: number
  readonly body: Uint8Array
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
}

/** A `HEAD` answers the headers of the `GET` with no body, so a cache or a probe sees the same metadata. */
const respond = (request: HttpServerRequest.HttpServerRequest, answer: Answer): HttpServerResponse.HttpServerResponse =>
  request.method === 'HEAD'
    ? HttpServerResponse.empty({
        status: answer.status,
        headers: { ...answer.headers, 'content-type': answer.contentType, 'content-length': String(answer.body.byteLength) },
      })
    : HttpServerResponse.uint8Array(answer.body, {
        status: answer.status,
        headers: { ...answer.headers, 'content-type': answer.contentType },
      })

const json = (status: number, body: Schema.Json): HttpServerResponse.HttpServerResponse => HttpServerResponse.jsonUnsafe(body, { status, headers: noStore })

const notFound = () => json(404, { error: 'no such page', hint: 'Open / for the web UI; only the built files are served.' })

const missingBuild = () => HttpServerResponse.text(buildPage, { status: 503, contentType: 'text/html; charset=utf-8', headers: noStore })

const framePrefix = '/ui/frame/'

/** `/ui/frame/<plugin>/<path under ui/>`, decoded once by `servePathOf`; `null` for any other shape. */
const framePathOf = (path: string): { readonly plugin: string; readonly file: string } | null => {
  if (!path.startsWith(framePrefix)) return null
  const rest = path.slice(framePrefix.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash === rest.length - 1) return null
  return { plugin: rest.slice(0, slash), file: rest.slice(slash + 1) }
}

/** A plugin's own frame document, from its `ui/` folder: `ui.module` validates the plugin and the path. */
const serveFrame = (
  request: HttpServerRequest.HttpServerRequest,
  frame: { readonly plugin: string; readonly file: string },
  readUiFile: NonNullable<WebAppRouteOptions['readUiFile']>,
) =>
  Effect.gen(function* () {
    const file = yield* readUiFile({ plugin: frame.plugin, path: `ui/${frame.file}` })
    if (file === null) return notFound()
    return respond(request, {
      status: 200,
      body: new TextEncoder().encode(file.source),
      contentType: file.contentType,
      headers: frameSecurityHeaders,
    })
  }).pipe(
    // The reader is the kernel's (`ui.module`, its own error channel): a file it cannot answer for is that frame's 500,
    // and the request still gets an answer that names the plugin.
    Effect.catch(error =>
      Effect.succeed(
        json(500, {
          error: `the UI file ui/${frame.file} of ${frame.plugin} could not be read: ${String(error)}`,
          hint: `Open / for the page. If this is your plugin, check that its ui/${frame.file} is in the build, then restart.`,
        }),
      ),
    ),
  )

/** The served page carries the marker the app reads instead of the Vite dev meta tags. */
const markServed = (html: string): string => {
  const meta = '<meta name="maocode-served" content="1">'
  return html.includes('<head>') ? html.replace('<head>', `<head>${meta}`) : `${meta}${html}`
}

const serveIndex = (request: HttpServerRequest.HttpServerRequest, asset: WebAsset) =>
  Effect.gen(function* () {
    const html = markServed(new TextDecoder().decode(yield* gunzip('/index.html', asset.gz)))
    return respond(request, {
      status: 200,
      body: new TextEncoder().encode(html),
      contentType: 'text/html; charset=utf-8',
      headers: noStore,
    })
  })

const serveAsset = (request: HttpServerRequest.HttpServerRequest, path: string, asset: WebAsset) =>
  Effect.gen(function* () {
    const gzipped = acceptsGzip(request)
    const body = gzipped ? asset.gz : yield* gunzip(path, asset.gz)
    // Everything under /assets/ is content-addressed by Vite (a hash in the name): it can be cached forever.
    const cacheControl = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
    const cachedHeaders = { ...pageSecurityHeaders, 'cache-control': cacheControl }
    const headers = gzipped ? { ...cachedHeaders, 'content-encoding': 'gzip', vary: 'accept-encoding' } : cachedHeaders
    return respond(request, { status: 200, body, contentType: contentTypeOf(path), headers })
  })

/** The `Origin` must be this server's own: a cross-site page must not redeem a code it somehow learned. */
const sameOrigin = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const origin = request.headers['origin']
  const host = request.headers['host']
  if (origin === undefined || host === undefined) return false
  return origin === `http://${host}` || origin === `https://${host}`
}

/** What the route hands `web.redeem`: the code plus whatever the transport knows about the caller. */
interface RedeemInput {
  code: string
  userAgent?: string
  address?: string
}

const login = (options: { readonly kernel: KernelShape }) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (!sameOrigin(request))
      return json(403, {
        error: 'a login must come from the served page itself',
        hint: 'Open the link with the whole fragment, from the same origin the page is served on; a cross-site POST is refused.',
      })
    const body = yield* request.text
    if (new TextEncoder().encode(body).byteLength > maxLoginBodyBytes)
      return json(400, { error: `the login body is larger than ${String(maxLoginBodyBytes)} bytes`, hint: 'Send only {"code": "<the #login= value>"}.' })
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(loginBody))(body)
    if (Option.isNone(decoded))
      return json(400, {
        error: 'the login body is not {"code": "<the #login= value>"}',
        hint: 'Copy the whole link; the page sends its fragment back as `code`.',
      })
    const input: RedeemInput = { code: decoded.value.code }
    const userAgent = request.headers['user-agent']
    if (userAgent !== undefined) input.userAgent = userAgent
    const address = Option.getOrNull(request.remoteAddress)
    if (address !== null) input.address = address
    return yield* options.kernel.invoke(webRedeem, input).pipe(
      Effect.provideService(CurrentInvocation, serviceInvocation),
      Effect.map(redeemed => json(200, redeemed)),
      Effect.catchTag('WebFailure', failure => Effect.succeed(json(401, { error: failure.message, hint: failure.hint }))),
      Effect.withSpan('web login exchange'),
    )
  })

/** What the route hands `web.requestAccess`: the body's name plus whatever the transport knows about the caller. */
interface AccessRequestInput {
  name?: string
  userAgent?: string
  address?: string
  host?: string
}

/** Every pre-auth POST is same-origin, so a cross-site page can neither ask nor poll. */
const crossOriginRefusal = () =>
  json(403, {
    error: 'this sign-in request must come from the served page itself',
    hint: 'Open / on the server and ask from that page; a cross-site POST is refused.',
  })

const bodyTooLarge = () =>
  json(400, {
    error: `the request body is larger than ${String(maxLoginBodyBytes)} bytes`,
    hint: 'Send only what the form holds, like {"name": "<your name>"}.',
  })

const accessRequestBody = (body: string): Option.Option<{ readonly name?: string }> =>
  Option.map(Schema.decodeUnknownOption(Schema.fromJsonString(requestBody))(body), decoded => (decoded.name === undefined ? {} : { name: decoded.name }))

/** `POST /web/request`: create one pending request, or tell the browser why it may not. */
const askAccess = (options: { readonly kernel: KernelShape }) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (!sameOrigin(request)) return crossOriginRefusal()
    const body = yield* request.text
    if (new TextEncoder().encode(body).byteLength > maxLoginBodyBytes) return bodyTooLarge()
    const decoded = accessRequestBody(body)
    if (Option.isNone(decoded))
      return json(400, { error: 'the request body is not {"name": "<your name>"}', hint: 'Leave the name field empty or send at most 40 characters.' })
    const input: AccessRequestInput = { ...decoded.value }
    const userAgent = request.headers['user-agent']
    if (userAgent !== undefined) input.userAgent = userAgent
    const address = Option.getOrNull(request.remoteAddress)
    if (address !== null) input.address = address
    const host = request.headers['host']
    if (host !== undefined && host.trim() !== '') input.host = host.trim().slice(0, 200)
    return yield* options.kernel.invoke(webRequestAccess, input).pipe(
      Effect.provideService(CurrentInvocation, serviceInvocation),
      Effect.map(created => json(200, created)),
      Effect.catchTag('WebRateLimited', limited => Effect.succeed(json(429, { error: limited.message, hint: limited.hint }))),
      Effect.catchTag('WebFailure', failure => Effect.succeed(json(400, { error: failure.message, hint: failure.hint }))),
      Effect.withSpan('web access request route'),
    )
  })

/** `POST /web/request/status`: the browser's poll; an approved request answers its one session token. */
const pollAccess = (options: { readonly kernel: KernelShape }) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (!sameOrigin(request)) return crossOriginRefusal()
    const body = yield* request.text
    if (new TextEncoder().encode(body).byteLength > maxLoginBodyBytes) return bodyTooLarge()
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(statusBody))(body)
    if (Option.isNone(decoded))
      return json(400, {
        error: 'the status body is not {"requestId": "<the id this browser holds>"}',
        hint: 'Reload the page and ask again: the id never leaves this browser.',
      })
    return yield* options.kernel.invoke(webRequestStatus, { requestId: decoded.value.requestId }).pipe(
      Effect.provideService(CurrentInvocation, serviceInvocation),
      Effect.map(status => json(200, status)),
      Effect.catchTag('WebFailure', failure => Effect.succeed(json(404, { error: failure.message, hint: failure.hint }))),
      Effect.withSpan('web access status route'),
    )
  })

const postRoute = (options: {
  readonly kernel: KernelShape
}): Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError.HttpServerError | InvokeError, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const [path = '/'] = request.url.split('?')
    if (path === '/web/login') return yield* login(options)
    if (path === '/web/request') return yield* askAccess(options)
    if (path === '/web/request/status') return yield* pollAccess(options)
    return json(404, {
      error: `${path} is not a sign-in endpoint`,
      hint: 'POST /web/login with a code, /web/request to ask the owner, or /web/request/status to poll a request.',
    })
  })

const serve = (
  options: WebAppRouteOptions,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError.HttpServerError | InvokeError | PlatformError.PlatformError | WebAssetsFailure,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method === 'POST') return yield* postRoute(options)
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return json(405, {
        error: `${request.method} is not served here`,
        hint: 'GET the page, or POST /web/login, /web/request or /web/request/status.',
      })
    const path = servePathOf(request)
    if (path === null) return notFound()
    const frame = framePathOf(path)
    if (frame !== null) {
      const readUiFile = options.readUiFile
      return readUiFile === undefined ? notFound() : yield* serveFrame(request, frame, readUiFile)
    }
    const assets = yield* options.assets
    if (Option.isNone(assets)) return missingBuild()
    const found = assets.value.get(path === '/' ? '/index.html' : path)
    if (found !== undefined) return yield* path === '/' || path === '/index.html' ? serveIndex(request, found) : serveAsset(request, path, found)
    // The catalog is a docs build's output: a build without one says "none here" without a failed request (the first-run
    // card and Discover both read it).
    if (path === '/catalog.json') return HttpServerResponse.empty({ status: 204, headers: noStore })
    // The page is `/` alone: the app keeps its state in the fragment and the query, so it has no client-routed paths to
    // fall back for. A path that names no built file is a typo, and saying so (404) is the only answer that helps.
    return notFound()
  })

export const webAppRoute = (
  options: WebAppRouteOptions,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError.HttpServerError | InvokeError | PlatformError.PlatformError,
  HttpServerRequest.HttpServerRequest
> =>
  serve(options).pipe(
    // A file the build wrote wrong is the person's to fix, and the message names how: rebuilding is one command, not a
    // broken page or a crashed request.
    Effect.catchTag('WebAssetsFailure', failure => Effect.succeed(json(500, { error: failure.message, hint: failure.hint }))),
    Effect.withSpan('web app serve'),
  )
