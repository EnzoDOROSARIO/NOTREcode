import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option } from 'effect'
import { Base64 } from 'effect/encoding'
import { setupAssetsPlugin } from '../setup-assets.ts'
import { decodeEmbeddedSetupAssets, loadSetupAssets } from '../src/commands/setup-bridge-assets.ts'
import { servedContentType, servedFile } from '../src/served-assets.ts'
import { setupRefusal } from '../src/commands/setup-web.ts'

const token = 'a'.repeat(48)
const request = (method: string, headers: Readonly<Record<string, string>>) => setupRefusal({ method, headers, port: 4000, token })

describe('mao setup --web refuses anything but its own page', () => {
  it('accepts the page: loopback Host, same Origin, the token', () => {
    assert.isUndefined(request('GET', { host: '127.0.0.1:4000', 'x-maocode-setup-token': token }))
    assert.isUndefined(request('POST', { host: 'localhost:4000', origin: 'http://localhost:4000', 'x-maocode-setup-token': token }))
  })

  it('refuses another Host (DNS rebinding), another Origin, a POST without Origin, a missing or wrong token', () => {
    assert.strictEqual(request('GET', { host: 'evil.example:4000', 'x-maocode-setup-token': token })?.error, 'refused Host evil.example:4000')
    assert.strictEqual(request('GET', { host: '127.0.0.1:4001', 'x-maocode-setup-token': token })?.error, 'refused Host 127.0.0.1:4001')
    assert.strictEqual(
      request('POST', { host: '127.0.0.1:4000', origin: 'http://evil.example', 'x-maocode-setup-token': token })?.error,
      'refused Origin http://evil.example',
    )
    assert.strictEqual(request('POST', { host: '127.0.0.1:4000', 'x-maocode-setup-token': token })?.error, 'refused a request without an Origin')
    assert.strictEqual(request('GET', { host: '127.0.0.1:4000' })?.error, 'missing or wrong setup token')
    assert.strictEqual(request('GET', { host: '127.0.0.1:4000', 'x-maocode-setup-token': `${token.slice(1)}b` })?.error, 'missing or wrong setup token')
    assert.include(request('GET', { host: '127.0.0.1:4000' })?.hint ?? '', 'mao setup --web printed')
  })
})

/** What the setup app's own build writes: `assets/app.js` and its index. */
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
    assert.strictEqual(servedFile('/%2e%2e/secrets.json'), undefined)
    assert.strictEqual(servedFile('/a/../../etc/passwd'), undefined)
    assert.strictEqual(servedFile('/%2e%2e%2fetc%2fpasswd'), undefined)
    assert.strictEqual(servedFile('/%zz'), undefined)
  })

  it('serves each extension with a content type, unknown ones as bytes', () => {
    assert.strictEqual(servedContentType('/index.html'), 'text/html; charset=utf-8')
    assert.strictEqual(servedContentType('/assets/app.js'), 'text/javascript; charset=utf-8')
    assert.strictEqual(servedContentType('/assets/app.css'), 'text/css; charset=utf-8')
    assert.strictEqual(servedContentType('/fonts/inter.woff2'), 'font/woff2')
    assert.strictEqual(servedContentType('/data/blob'), 'application/octet-stream')
  })

  it.effect(
    'prefers the map the build inlined, decodes it, and falls back to the checkout only without one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-assets-' })
        const embedded = { '/index.html': yield* compress('embedded'), '/assets/app.js': yield* compress('js') }

        const binary = yield* loadSetupAssets({ directory, embedded })
        assert.isTrue(Option.isSome(binary))
        if (Option.isSome(binary)) {
          assert.strictEqual(binary.value.source, 'binary')
          assert.strictEqual(binary.value.files.get('/index.html')?.length, 'embedded'.length)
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
        const ofTheCheckout = yield* loadSetupAssets({ directory, embedded })
        assert.strictEqual(Option.isSome(ofTheCheckout) ? ofTheCheckout.value.source : 'none', 'binary')
      }).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 10_000 },
  )

  it.effect(
    'fails closed on a corrupt embedded map instead of serving nothing',
    () =>
      Effect.gen(function* () {
        const decoded = yield* decodeEmbeddedSetupAssets({ '/index.html': 'not base64 !!' }).pipe(Effect.flip)
        assert.include(decoded.hint, 'node apps/cli/build.ts')
        const malformed = yield* decodeEmbeddedSetupAssets({ '/index.html': Base64.encode(new TextEncoder().encode('plain, not gzip')) }).pipe(Effect.flip)
        assert.include(malformed.message, 'not a gzip stream')
      }).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 10_000 },
  )

  it('replaces only the placeholder module with the map, leaving the rest of the graph alone', () => {
    const plugin = setupAssetsPlugin({ assets: { '/index.html': 'abc' }, files: 1, gzipBytes: 3 })
    assert.strictEqual(plugin.name, 'mao-setup-assets')
    assert.strictEqual(plugin.load('/repo/apps/cli/src/setup-embedded-assets.ts'), 'export const embeddedSetupAssets = {"/index.html":"abc"}\n')
    assert.isNull(plugin.load('/repo/apps/cli/src/commands/setup-web.ts'))
  })
})
