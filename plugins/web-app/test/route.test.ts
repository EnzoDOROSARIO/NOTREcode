import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { makeNodeHttpServer } from '@maocode/transport'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpServer } from 'effect/http'
import { loadAssetsFrom, type WebAssets, webAccessRequests, webApproveAccess, webAppPlugin, webAppRoute, webLogin, webSessions } from '../src/index.ts'

/** Alice mints the login link the browser redeems. */
const alice = human('alice')

const indexHtml =
  '<!doctype html><html><head><meta charset="utf-8"><title>maocode</title></head><body><div id="root"></div><script type="module" src="/assets/index-abc123.js"></script></body></html>'
const bundleJs = 'console.log("served from the server")\n'

const tempDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.makeTempDirectoryScoped()
})

/** A built `apps/web/dist` stand-in: the files a Vite build leaves. */
const builtDist = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* tempDirectory
  yield* fs.makeDirectory(path.join(directory, 'assets'), { recursive: true })
  yield* fs.writeFileString(path.join(directory, 'index.html'), indexHtml)
  yield* fs.writeFileString(path.join(directory, 'assets', 'index-abc123.js'), bundleJs)
  yield* fs.writeFileString(path.join(directory, 'sw.js'), 'self.addEventListener("install", () => self.skipWaiting())\n')
  return directory
})

interface Served {
  readonly kernel: KernelShape
  readonly url: string
  readonly client: HttpClient.HttpClient
}

/** The plugin UI files the frame route serves: a sandboxed page and the script beside it. */
const pluginUiFiles = new Map<string, { readonly source: string; readonly contentType: 'text/html' | 'text/javascript' | 'text/css' }>([
  [
    'agent-mail/messages.html',
    { source: '<!doctype html><html><body><ol id="mail"></ol><script src="messages.js"></script></body></html>', contentType: 'text/html' },
  ],
  ['agent-mail/messages.js', { source: 'document.getElementById("mail").replaceChildren("No messages.")\n', contentType: 'text/javascript' }],
])

const readUiFile = (input: { readonly plugin: string; readonly path: string }) => {
  const file = pluginUiFiles.get(`${input.plugin}/${input.path.slice('ui/'.length)}`)
  return file === undefined ? Effect.succeed(null) : Effect.succeed(file)
}

const serving = (
  options: { readonly dist?: string },
  readUiFile?: (input: {
    readonly plugin: string
    readonly path: string
  }) => Effect.Effect<{ readonly source: string; readonly contentType: 'text/html' | 'text/javascript' | 'text/css' } | null, unknown>,
) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([webAppPlugin()])
    const assets = options.dist === undefined ? Option.none<WebAssets>() : yield* loadAssetsFrom(options.dist)
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    const routeOptions = { kernel, assets: Effect.succeed(assets) }
    yield* server.serve(webAppRoute(readUiFile === undefined ? routeOptions : Object.assign(routeOptions, { readUiFile })))
    const client = yield* HttpClient.HttpClient
    return { kernel, url: HttpServer.formatAddress(server.address), client } satisfies Served
  })

const answer = (client: HttpClient.HttpClient, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const response = yield* client.execute(request)
    const body = yield* response.text
    return { status: response.status, headers: response.headers, body }
  })

const raw = (client: HttpClient.HttpClient, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const response = yield* client.execute(request)
    const bytes = new Uint8Array(yield* response.arrayBuffer)
    return { status: response.status, headers: response.headers, bytes }
  })

const Redeemed = Schema.Struct({ token: Schema.String, sessionId: Schema.String, participant: Schema.Struct({ id: Schema.String }), expiresAt: Schema.Int })
const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.String })
const decodeRedeemed = Schema.decodeUnknownEffect(Schema.fromJsonString(Redeemed))
const decodeRefusal = Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))

const gunzip = (bytes: Uint8Array) =>
  Effect.promise(() => new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'))).text())

const codeOf = (link: string): string => {
  const marker = '#login='
  const at = link.indexOf(marker)
  return at === -1 ? '' : link.slice(at + marker.length)
}

const loginRequest = (url: string, code: string, origin?: string) => {
  const withBody = HttpClientRequest.bodyJsonUnsafe({ code })
  return origin === undefined
    ? HttpClientRequest.post(`${url}/web/login`).pipe(withBody)
    : HttpClientRequest.post(`${url}/web/login`).pipe(withBody, HttpClientRequest.setHeader('origin', origin))
}

const scenario = (
  title: string,
  options: {
    readonly built?: boolean
    readonly readUiFile?: (input: {
      readonly plugin: string
      readonly path: string
    }) => Effect.Effect<{ readonly source: string; readonly contentType: 'text/html' | 'text/javascript' | 'text/css' } | null, unknown>
  },
  body: (served: Served) => Effect.Effect<void, unknown>,
) =>
  it.effect(title, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path
        const database = path.join(yield* tempDirectory, 'web-app.db')
        yield* Effect.gen(function* () {
          const dist = options.built === false ? undefined : yield* builtDist
          const served = yield* serving(dist === undefined ? {} : { dist }, options.readUiFile)
          yield* body(served)
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: database })))
      }),
    ).pipe(Effect.provide([NodeServices.layer, NodeHttpClient.layerNodeHttp])),
  )

describe('web app route', () => {
  scenario('GET / serves the built page with the served marker, a strict CSP and no-store', {}, ({ client, url }) =>
    Effect.gen(function* () {
      const page = yield* answer(client, HttpClientRequest.get(`${url}/`))
      assert.strictEqual(page.status, 200)
      assert.include(page.body, '<meta name="maocode-served" content="1">')
      assert.include(page.body, '<script type="module" src="/assets/index-abc123.js">', 'the page is the server build, unchanged')
      assert.strictEqual(page.headers['cache-control'], 'no-store')
      const csp = page.headers['content-security-policy'] ?? ''
      assert.include(csp, "default-src 'self'")
      assert.include(csp, "script-src 'self' data:", 'a plugin UI module arrives as a data: module')
      assert.include(csp, "connect-src 'self'")
      assert.include(csp, "frame-ancestors 'none'")
      assert.strictEqual(page.headers['referrer-policy'], 'no-referrer')
      assert.strictEqual(page.headers['x-content-type-options'], 'nosniff')

      // No client-routed paths exist (the app keeps its state in the fragment and the query), so a path nobody built is
      // a typo: a 404 with the address that works, never the page with a 200.
      const typo = yield* answer(client, HttpClientRequest.get(`${url}/nope`))
      assert.strictEqual(typo.status, 404)
      assert.include(typo.body, 'Open / for the web UI')
      const threadPath = yield* answer(client, HttpClientRequest.get(`${url}/threads/abc`))
      assert.strictEqual(threadPath.status, 404, 'a path no file backs is not the app')

      const head = yield* answer(client, HttpClientRequest.head(`${url}/`))
      assert.strictEqual(head.status, 200)
      assert.strictEqual(head.body, '', 'HEAD answers the headers with no body')

      const missing = yield* answer(client, HttpClientRequest.get(`${url}/assets/missing.js`))
      assert.strictEqual(missing.status, 404)
    }),
  )

  scenario('a built asset ships gzip and an immutable cache, and the page never caches', {}, ({ client, url }) =>
    Effect.gen(function* () {
      const plain = yield* answer(client, HttpClientRequest.get(`${url}/assets/index-abc123.js`))
      assert.strictEqual(plain.status, 200)
      assert.include(plain.body, 'served from the server')
      assert.include(plain.headers['content-type'] ?? '', 'text/javascript')
      assert.strictEqual(plain.headers['content-encoding'], undefined, 'no Accept-Encoding means the bytes are already decoded')

      const gzipped = yield* raw(client, HttpClientRequest.get(`${url}/assets/index-abc123.js`).pipe(HttpClientRequest.setHeader('accept-encoding', 'gzip')))
      assert.strictEqual(gzipped.status, 200)
      assert.strictEqual(gzipped.headers['content-encoding'], 'gzip')
      assert.strictEqual(gzipped.headers['cache-control'], 'public, max-age=31536000, immutable')
      assert.strictEqual(gzipped.headers['vary'], 'accept-encoding')
      assert.strictEqual(gzipped.bytes[0], 0x1f, 'the body starts with the gzip magic number')
      assert.strictEqual(gzipped.bytes[1], 0x8b)
      assert.include(yield* gunzip(gzipped.bytes), 'served from the server')
    }),
  )

  scenario('a traversal in the path is a 404, never a file outside dist', {}, ({ client, url }) =>
    Effect.gen(function* () {
      const traversal = yield* answer(client, HttpClientRequest.get(`${url}/..%2f..%2fetc/passwd`))
      assert.strictEqual(traversal.status, 404)
      assert.notInclude(traversal.body, 'root:')
      const encodedDot = yield* answer(client, HttpClientRequest.get(`${url}/assets/%2e%2e%2findex.html`))
      assert.strictEqual(encodedDot.status, 404)
    }),
  )

  scenario('a login redeems from the same origin once, and a cross-origin or replayed POST is refused', {}, ({ client, url, kernel }) =>
    Effect.gen(function* () {
      const minted = yield* kernel.invoke(webLogin, { origin: url }).pipe(withInvocation(alice))
      const code = codeOf(minted.link)
      assert.match(code, /^[A-Za-z0-9_-]{43}$/)

      const noOrigin = yield* answer(client, loginRequest(url, code))
      assert.strictEqual(noOrigin.status, 403, 'a POST without Origin is refused')

      const foreign = yield* answer(client, loginRequest(url, code, 'https://evil.example'))
      assert.strictEqual(foreign.status, 403, 'a POST from another origin is refused')

      const redeemed = yield* answer(client, loginRequest(url, code, url))
      assert.strictEqual(redeemed.status, 200)
      const body = yield* decodeRedeemed(redeemed.body)
      assert.match(body.token, /^mws_[A-Za-z0-9_-]{43}$/)
      assert.strictEqual(body.participant.id, 'alice', 'the session acts as the participant who minted the link')
      assert.isAbove(body.expiresAt, 0)
      // The page keeps the id of its own session, so Settings › Sessions ends this device and never another one.
      assert.strictEqual(body.sessionId.length, 22, 'the redeem answers the id of the row it minted')
      assert.strictEqual(redeemed.headers['cache-control'], 'no-store')

      const replayed = yield* answer(client, loginRequest(url, code, url))
      assert.strictEqual(replayed.status, 401, 'a code works once')
      const refused = yield* decodeRefusal(replayed.body)
      assert.include(refused.hint, 'mao web login')
    }),
  )

  scenario('a plugin frame is served from its own route with a narrow policy, never the page CSP', { readUiFile }, ({ client, url }) =>
    Effect.gen(function* () {
      const frame = yield* answer(client, HttpClientRequest.get(`${url}/ui/frame/agent-mail/messages.html`))
      assert.strictEqual(frame.status, 200)
      assert.include(frame.headers['content-type'] ?? '', 'text/html')
      assert.strictEqual(frame.headers['cache-control'], 'no-store')
      assert.strictEqual(frame.headers['x-content-type-options'], 'nosniff')
      assert.strictEqual(frame.headers['referrer-policy'], 'no-referrer')
      const csp = frame.headers['content-security-policy'] ?? ''
      assert.include(csp, "default-src 'none'")
      assert.include(csp, "script-src 'self'", 'the frame script is a served file, same origin')
      assert.include(csp, "style-src 'unsafe-inline'", 'the frame ships its own inline styles')
      assert.include(csp, "connect-src 'none'", 'the frame talks to the page, never the network')
      assert.include(csp, "frame-ancestors 'self'", 'only this served page embeds it')
      const scriptSrc = /script-src ([^;]+)/u.exec(csp)?.[1] ?? ''
      assert.notInclude(scriptSrc, 'data:', 'the page policy does not leak into the frame script')
      assert.notInclude(scriptSrc, 'unsafe-inline', 'no inline script is allowed')

      const script = yield* answer(client, HttpClientRequest.get(`${url}/ui/frame/agent-mail/messages.js`))
      assert.strictEqual(script.status, 200)
      assert.include(script.headers['content-type'] ?? '', 'text/javascript')
      assert.include(script.body, 'No messages.')

      const missing = yield* answer(client, HttpClientRequest.get(`${url}/ui/frame/agent-mail/missing.html`))
      assert.strictEqual(missing.status, 404, 'an unknown UI file is a 404, not a 500')

      const traversal = yield* answer(client, HttpClientRequest.get(`${url}/ui/frame/agent-mail/..%2f..%2fetc/passwd`))
      assert.strictEqual(traversal.status, 404)
      assert.notInclude(traversal.body, 'root:')
    }),
  )

  scenario('a plugin frame without the UI reader answers 404', {}, ({ client, url }) =>
    Effect.gen(function* () {
      const frame = yield* answer(client, HttpClientRequest.get(`${url}/ui/frame/agent-mail/messages.html`))
      assert.strictEqual(frame.status, 404)
    }),
  )

  scenario('a malformed login body is a 400, not a 500', {}, ({ client, url }) =>
    Effect.gen(function* () {
      const notJson = yield* answer(
        client,
        HttpClientRequest.post(`${url}/web/login`).pipe(HttpClientRequest.setHeader('origin', url), HttpClientRequest.bodyText('code=oops')),
      )
      assert.strictEqual(notJson.status, 400)
      const noCode = yield* answer(client, loginRequest(url, '', url))
      assert.strictEqual(noCode.status, 400)
    }),
  )

  scenario('a sign-in request is same-origin, shows its match code, and its status hands over one session', {}, ({ client, url, kernel }) =>
    Effect.gen(function* () {
      const cross = yield* answer(client, HttpClientRequest.post(`${url}/web/request`).pipe(HttpClientRequest.bodyJsonUnsafe({ name: 'Mallory' })))
      assert.strictEqual(cross.status, 403, 'a request without Origin is refused')
      const foreign = yield* answer(
        client,
        HttpClientRequest.post(`${url}/web/request`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ name: 'Mallory' }),
          HttpClientRequest.setHeader('origin', 'https://evil.example'),
        ),
      )
      assert.strictEqual(foreign.status, 403, 'a request from another origin is refused')

      const made = yield* answer(
        client,
        HttpClientRequest.post(`${url}/web/request`).pipe(HttpClientRequest.bodyJsonUnsafe({ name: 'Visitor' }), HttpClientRequest.setHeader('origin', url)),
      )
      assert.strictEqual(made.status, 200, made.body)
      const created = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ requestId: Schema.String, matchCode: Schema.String, host: Schema.String })),
      )(made.body)
      assert.match(created.matchCode, /^[a-z]+-[a-z]+$/u)

      const pending = yield* kernel.invoke(webAccessRequests, {}).pipe(withInvocation(alice))
      assert.strictEqual(pending.requests.length, 1)
      assert.strictEqual(pending.requests[0]?.matchCode, created.matchCode)
      assert.notInclude(JSON.stringify(pending), created.requestId, 'the owner never sees the browser’s request id')

      const status = (requestId: string) =>
        answer(
          client,
          HttpClientRequest.post(`${url}/web/request/status`).pipe(HttpClientRequest.bodyJsonUnsafe({ requestId }), HttpClientRequest.setHeader('origin', url)),
        )
      const waiting = yield* status(created.requestId)
      assert.include(waiting.body, '"Pending"')

      const unknown = yield* status('unknown-request-id')
      assert.strictEqual(unknown.status, 404, 'an unknown request id is a 404, never a status')

      yield* kernel.invoke(webApproveAccess, { id: pending.requests[0]?.id ?? '' }).pipe(withInvocation(alice))
      const approved = yield* status(created.requestId)
      const session = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            _tag: Schema.Literal('Approved'),
            token: Schema.String,
            sessionId: Schema.String,
            participant: Schema.Struct({ id: Schema.String }),
          }),
        ),
      )(approved.body)
      assert.match(session.token, /^mws_/u)
      assert.strictEqual(session.participant.id, 'alice', 'the browser acts as the owner who approved')
      const listed = yield* kernel.invoke(webSessions, {}).pipe(withInvocation(alice))
      assert.include(
        listed.sessions.map(each => each.id),
        session.sessionId,
        'the approved page learns the id of its own session',
      )
      assert.include((yield* status(created.requestId)).body, '"Used"', 'one request yields one session')
    }),
  )

  scenario('a checkout with no dist answers 503 with the build command', { built: false }, ({ client, url }) =>
    Effect.gen(function* () {
      const page = yield* answer(client, HttpClientRequest.get(`${url}/`))
      assert.strictEqual(page.status, 503)
      assert.include(page.body, 'node apps/web/src/build.ts')
      assert.strictEqual(page.headers['cache-control'], 'no-store')
    }),
  )

  scenario('a build without catalog.json answers it with 204 and no body, never a 404', {}, ({ client, url }) =>
    Effect.gen(function* () {
      const catalog = yield* answer(client, HttpClientRequest.get(`${url}/catalog.json`))
      assert.strictEqual(catalog.status, 204, 'a docs build without a catalog says "none here", never a failed request')
      assert.strictEqual(catalog.body, '')
      assert.strictEqual(catalog.headers['cache-control'], 'no-store')
      const typo = yield* answer(client, HttpClientRequest.get(`${url}/nope`))
      assert.strictEqual(typo.status, 404, 'a path nobody built is still a typo')
    }),
  )
})
