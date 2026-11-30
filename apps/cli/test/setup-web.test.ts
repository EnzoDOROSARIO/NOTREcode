import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { Base64 } from 'effect/encoding'
import { setupAssetsPlugin, SetupAssetMap } from '../setup-assets.ts'
import { decodeEmbeddedSetupAssets, loadSetupAssets } from '../src/commands/setup-bridge-assets.ts'
import { makeSetupBridge } from '../src/commands/setup-bridge.ts'
import { builderSource, setupLinkLines } from '../src/commands/setup-web.ts'
import { servedContentType, servedFile } from '../src/served-assets.ts'
import { runCliIn, scratch } from './harness.ts'

/** The session lifetime the bridge uses, spelled here so a change to it has to change this test. */
const ttlMs = 30 * 60_000
/** The largest body the bridge accepts. */
const bodyLimit = 8 * 1024

/** The bridge's clock: only a test moves it, so expiry is exact rather than timed. */
let now = 1_000_000

/** A bridge whose tokens count up, so the cookie and the CSRF token are distinct and stable in the assertions. */
const bridgeOf = (options: { readonly ttlMs?: number } = {}) => {
  let token = 0
  const random = (bytes: number) => String((token += 1)).padStart(bytes * 2, '0')
  return options.ttlMs === undefined
    ? makeSetupBridge({ port: 4000, now: () => now, random })
    : makeSetupBridge({ port: 4000, now: () => now, ttlMs: options.ttlMs, random })
}

/** A bridge past its exchange: the page's cookie and CSRF token are what the rest of the tests present. */
const sessionOf = () => {
  const bridge = bridgeOf()
  const exchanged = bridge.exchange({ bootstrap: bridge.bootstrap() })
  assert.isTrue(exchanged.ok)
  return { bridge, session: exchanged.ok ? exchanged.session : { value: '', csrf: '', expiresAt: 0 } }
}

const pageHeaders = { host: '127.0.0.1:4000', origin: 'http://127.0.0.1:4000', 'content-type': 'application/json' }

const headersOf = (session: { readonly value: string; readonly csrf: string } | undefined, extra: Readonly<Record<string, string | undefined>> = {}) =>
  session === undefined
    ? { ...pageHeaders, ...extra }
    : { ...pageHeaders, cookie: `maocode_setup_session=${session.value}`, 'x-maocode-csrf': session.csrf, ...extra }

describe('the setup bridge refuses anything but its own page', () => {
  it('prints the capability in a fragment, never a query string, and has no session before the exchange', () => {
    const bridge = makeSetupBridge({ port: 4000, now: () => now })
    assert.match(bridge.bootstrap(), /^[0-9a-f]{48}$/)
    assert.isUndefined(bridge.session())
    assert.include(bridge.cookieHeader(undefined), 'Max-Age=0')
  })

  it('exchanges the fragment once for an HttpOnly, SameSite=Strict cookie plus a distinct CSRF token', () => {
    now = 1_000_000
    const { bridge, session } = sessionOf()
    assert.notStrictEqual(session.value, session.csrf)
    assert.strictEqual(session.expiresAt, now + ttlMs)
    const cookie = bridge.cookieHeader(session)
    assert.include(cookie, 'HttpOnly')
    assert.include(cookie, 'SameSite=Strict')
    assert.include(cookie, 'Path=/')
    assert.include(cookie, `Max-Age=${ttlMs / 1000}`)
    assert.notInclude(cookie, 'Secure')

    const replay = bridge.exchange({ bootstrap: bridge.bootstrap() })
    assert.strictEqual(replay.ok ? 'ok' : replay.refusal.error, 'that bootstrap token was already used')
  })

  it('refuses a wrong bootstrap token without spending the good one', () => {
    const bridge = bridgeOf()
    const wrong = bridge.exchange({ bootstrap: 'f'.repeat(48) })
    assert.strictEqual(wrong.ok ? 'ok' : wrong.refusal.error, 'wrong bootstrap token')
    assert.isTrue(bridge.exchange({ bootstrap: bridge.bootstrap() }).ok)
  })

  it('refuses another Host (DNS rebinding), another Origin, and a write with no Origin', () => {
    const { bridge, session } = sessionOf()
    const url = '/api/setup/review'
    assert.strictEqual(
      bridge.guard({ method: 'POST', url, headers: headersOf(session, { host: 'evil.example:4000' }), now })?.error,
      'refused Host evil.example:4000',
    )
    assert.strictEqual(
      bridge.guard({ method: 'POST', url, headers: headersOf(session, { origin: 'http://evil.example' }), now })?.error,
      'refused Origin http://evil.example',
    )
    assert.strictEqual(
      bridge.guard({ method: 'POST', url, headers: headersOf(session, { origin: undefined }), now })?.error,
      'refused a write without an Origin',
    )
  })

  it('refuses a write that is not JSON, and a body over the limit, before reading either', () => {
    const { bridge, session } = sessionOf()
    const url = '/api/setup/secrets'
    assert.strictEqual(bridge.guard({ method: 'POST', url, headers: headersOf(session, { 'content-type': 'text/plain' }), now })?.status, 415)
    assert.strictEqual(bridge.guard({ method: 'POST', url, headers: headersOf(session), now })?.status, 411)
    assert.isUndefined(bridge.guard({ method: 'DELETE', url: '/api/setup/session', headers: headersOf(session), now }))
    assert.strictEqual(bridge.guard({ method: 'POST', url, headers: headersOf(session, { 'content-length': 'not-a-number' }), now })?.status, 400)
    assert.strictEqual(bridge.guard({ method: 'POST', url, headers: headersOf(session, { 'content-length': String(bodyLimit + 1) }), now })?.status, 413)
    assert.isUndefined(bridge.guard({ method: 'POST', url, headers: headersOf(session, { 'content-length': '42' }), now }))
  })

  it('refuses a call with no session, the wrong cookie, the wrong CSRF token, or a non-API path', () => {
    const { bridge, session } = sessionOf()
    const url = '/api/setup/state'
    assert.strictEqual(bridgeOf().guard({ method: 'GET', url, headers: headersOf(undefined), now })?.error, 'no setup session')
    assert.strictEqual(
      bridge.guard({ method: 'GET', url, headers: headersOf(session, { cookie: 'maocode_setup_session=deadbeef' }), now })?.error,
      'missing or wrong setup session cookie',
    )
    assert.strictEqual(
      bridge.guard({ method: 'GET', url, headers: headersOf(session, { 'x-maocode-csrf': 'nope' }), now })?.error,
      'missing or wrong CSRF token',
    )
    assert.strictEqual(bridge.guard({ method: 'GET', url: '/index.html', headers: headersOf(session), now })?.status, 404)
  })

  it('accepts the page after the exchange, and stops accepting it after expiry, finish or revocation', () => {
    now = 1_000_000
    const { bridge, session } = sessionOf()
    assert.isUndefined(bridge.guard({ method: 'GET', url: '/api/setup/state', headers: headersOf(session), now }))

    now += ttlMs
    assert.strictEqual(bridge.guard({ method: 'GET', url: '/api/setup/state', headers: headersOf(session), now })?.error, 'the setup session expired')
    assert.isUndefined(bridge.session())

    const again = bridgeOf()
    const second = again.exchange({ bootstrap: again.bootstrap() })
    assert.isTrue(second.ok)
    again.revoke()
    assert.isUndefined(again.session())
    assert.strictEqual(again.exchange({ bootstrap: 'a'.repeat(48) }).ok, false)
  })

  it('refuses the exchange once its printed link expired', () => {
    now = 1_000_000
    const bridge = bridgeOf({ ttlMs: 5_000 })
    now += 5_000
    const late = bridge.exchange({ bootstrap: bridge.bootstrap() })
    assert.strictEqual(late.ok ? 'ok' : late.refusal.error, 'the setup link expired')
  })
})

/** What the setup app's own build writes: `index.html` and an asset. */
const compress = (text: string) =>
  Effect.promise(() => new Response(new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => Base64.encode(new Uint8Array(buffer))),
  )

describe('the setup app a binary carries, and the files it serves', () => {
  it('maps URLs to files without leaving the directory', () => {
    assert.strictEqual(servedFile('/'), '/index.html')
    assert.strictEqual(servedFile('/?token=abc'), '/index.html')
    assert.strictEqual(servedFile('/catalog/goals/'), '/catalog/goals/index.html')
    assert.strictEqual(servedFile('/assets/app.js'), '/assets/app.js')
    assert.isUndefined(servedFile('/%2e%2e/secrets.json'))
    assert.isUndefined(servedFile('/a/../../etc/passwd'))
    assert.isUndefined(servedFile('/%2e%2e%2fetc%2fpasswd'))
    assert.isUndefined(servedFile('/%zz'))
  })

  it('serves each extension with a content type, unknown ones as bytes', () => {
    assert.strictEqual(servedContentType('/index.html'), 'text/html; charset=utf-8')
    assert.strictEqual(servedContentType('/assets/app.js'), 'text/javascript; charset=utf-8')
    assert.strictEqual(servedContentType('/assets/app.css'), 'text/css; charset=utf-8')
    assert.strictEqual(servedContentType('/fonts/inter.woff2'), 'font/woff2')
    assert.strictEqual(servedContentType('/data/blob'), 'application/octet-stream')
  })

  it.effect('prefers the map the build inlined, decodes it, and falls back to the checkout only without one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-assets-' })
      const embedded = { '/index.html': yield* compress('embedded'), '/assets/app.js': yield* compress('js') }

      const binary = yield* loadSetupAssets({ directory, embedded })
      assert.isTrue(Option.isSome(binary))
      if (Option.isSome(binary)) {
        assert.strictEqual(binary.value.source, 'binary')
        assert.strictEqual(new TextDecoder().decode(binary.value.files.get('/index.html')), 'embedded')
        assert.strictEqual(new TextDecoder().decode(binary.value.files.get('/assets/app.js')), 'js')
      }

      assert.isTrue(Option.isNone(yield* loadSetupAssets({ directory, embedded: null })))

      yield* fs.writeFileString(`${directory}/index.html`, 'checkout')
      const checkout = yield* loadSetupAssets({ directory, embedded: null })
      assert.isTrue(Option.isSome(checkout))
      if (Option.isSome(checkout)) {
        assert.strictEqual(checkout.value.source, 'checkout')
        assert.strictEqual(new TextDecoder().decode(checkout.value.files.get('/index.html')), 'checkout')
      }
      const stillTheBinary = yield* loadSetupAssets({ directory, embedded })
      assert.strictEqual(Option.isSome(stillTheBinary) ? stillTheBinary.value.source : 'none', 'binary')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('fails closed on a corrupt embedded map instead of serving nothing', () =>
    Effect.gen(function* () {
      const malformed = yield* decodeEmbeddedSetupAssets({ '/index.html': Base64.encode(new TextEncoder().encode('plain, not gzip')) }).pipe(Effect.flip)
      assert.include(malformed.message, 'not a gzip stream')
      assert.include(malformed.hint, 'node apps/cli/build.ts')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /**
   * plans/17 DOC3: `mao setup --web --page builder` from an installed `mao` had no page, because only the setup app was
   * embedded and the builder was read from `docs/site/dist` beside the sources. The build now reads the builder's own
   * dist into the same map under `/builder/`, so one artifact serves both pages.
   */
  it.effect('carries the docs profile builder under /builder, so an install serves it with no checkout', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-collect-' })
      const app = path.join(root, 'setup', 'dist')
      const builder = path.join(root, 'site', 'builder')
      yield* fs.makeDirectory(app, { recursive: true })
      yield* fs.makeDirectory(builder, { recursive: true })
      yield* fs.writeFileString(path.join(app, 'index.html'), 'the setup app')
      yield* fs.writeFileString(path.join(builder, 'index.html'), 'the profile builder')

      const collected = yield* SetupAssetMap.collect({ app, builder })
      assert.isTrue(Option.isSome(collected))
      if (Option.isSome(collected)) {
        const generated = setupAssetsPlugin(collected.value).load('/repo/apps/cli/src/setup-embedded-assets.ts')
        assert.include(generated ?? '', '"/builder/index.html"', 'the builder page is in the map the binary carries')
        assert.include(generated ?? '', '"/index.html"', 'and the setup app still is')
        assert.strictEqual(collected.value.files, 2)
      }

      // A checkout whose docs site was never built carries no builder: the command keeps its `node --run docs:build` hint.
      const withoutBuilder = yield* SetupAssetMap.collect({ app, builder: path.join(root, 'site', 'missing') })
      assert.isTrue(Option.isSome(withoutBuilder))
      if (Option.isSome(withoutBuilder)) assert.strictEqual(withoutBuilder.value.files, 1)
      assert.isTrue(Option.isNone(yield* SetupAssetMap.collect({ app: path.join(root, 'setup', 'missing'), builder })))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('replaces only the placeholder module with the map, leaving the rest of the graph alone', () => {
    const plugin = setupAssetsPlugin({ assets: { '/index.html': 'abc' }, files: 1, gzipBytes: 3 })
    assert.strictEqual(plugin.name, 'mao-setup-assets')
    assert.strictEqual(
      plugin.load('/repo/apps/cli/src/setup-embedded-assets.ts'),
      'export const embeddedSetupAssets = {"/index.html":"abc"}' + String.fromCharCode(10),
    )
    assert.isNull(plugin.load('/repo/apps/cli/src/commands/setup-web.ts'))
  })
})

/**
 * What a person at the terminal reads, in each state the command can end in: the state word first (so a reader greps
 * "expired" instead of decoding a glyph), the one-use link with its host and port, then the one action left.
 */
describe('what `mao setup --web` tells the terminal', () => {
  const url = 'http://127.0.0.1:41234/#a'.concat('0'.repeat(47))

  it('leads with the state word and prints the link it serves, rooted, with the one action', () => {
    assert.deepStrictEqual(setupLinkLines({ _tag: 'Ready', url, opened: false }), [
      `ready    setup: ${url}`,
      'next: open that link in a browser to finish setup; Ctrl+C stops the server',
    ])
    assert.deepStrictEqual(setupLinkLines({ _tag: 'Ready', url, opened: true }), [
      `ready    setup: ${url}`,
      'next: finish the page in the browser that opened it (MAOCODE_OPEN=0 skips opening it); Ctrl+C stops the server',
    ])
  })

  it('says an expired link expired, and names the command that makes a fresh one', () => {
    assert.deepStrictEqual(setupLinkLines({ _tag: 'Expired' }), [
      'expired  setup link expired; the server stopped',
      'next: run `mao setup --web` again for a fresh link',
    ])
  })

  it('says a finished session finished, with nothing left to do', () => {
    assert.deepStrictEqual(setupLinkLines({ _tag: 'Done' }), ['done     setup finished; the server stopped'])
  })
})

// The command resolves the setup app from its own `import.meta.url`, so a checkout that built it cannot stand in for one
// that did not: the skip names which checkout this is, instead of a test that runs and asserts nothing.
const setupAppBuilt = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dist = yield* path.fromFileUrl(new URL('../../setup/dist', import.meta.url))
    return yield* fs.exists(path.join(dist, 'index.html'))
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.provide(NodeServices.layer),
  ),
)

/**
 * 028274d9c: `--page` names the page the command serves or refuses. Asking for the setup app in a checkout that never
 * built `apps/setup/dist` used to fall back to the docs profile builder, so the page someone named was not the page they
 * got; it is a refusal that names the build command instead.
 */
describe.skipIf(setupAppBuilt)('mao setup --web --page app', () => {
  it.live(
    'refuses with the build command when apps/setup/dist is missing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['setup', '--web', '--page', 'app'] })
        assert.isFalse(refused.success, refused.output)
        assert.strictEqual(refused.failure?.message, 'the setup app is not built')
        assert.include(refused.failure?.hint ?? '', 'node apps/setup/src/build.ts', 'the hint names the build that makes the page')
        assert.include(refused.failure?.hint ?? '', '--page builder', 'and the page that needs no build')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    30_000,
  )
})

it.effect('serves the embedded builder when the checkout has no docs site', () =>
  Effect.sync(() => {
    assert.strictEqual(builderSource({ app: { source: 'binary', files: new Map([['/builder/index.html', new Uint8Array()]]) }, siteBuilt: false }), 'embedded')
    assert.isUndefined(builderSource({ app: { source: 'binary', files: new Map() }, siteBuilt: false }))
  }),
)
