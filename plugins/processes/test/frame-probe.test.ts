import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { processesProbe } from '../src/contracts.ts'
import { FramePolicy } from '../src/frame-probe.ts'
import { PreviewAddress } from '../src/preview-address.ts'
import { installation, kernelWith } from './harness.ts'

const page = 'http://192.168.1.44:7340'

describe('frame policy', () => {
  it('lets a page frame an address unless X-Frame-Options or frame-ancestors refuses its origin', () => {
    const refusal = (headers: { readonly xFrameOptions?: string; readonly contentSecurityPolicy?: string }, origin: string | undefined = page) =>
      FramePolicy.refusal({ url: 'http://localhost:5173/', origin, xFrameOptions: headers.xFrameOptions, contentSecurityPolicy: headers.contentSecurityPolicy })
    assert.strictEqual(refusal({}), '')
    assert.strictEqual(refusal({ xFrameOptions: 'DENY' }), 'X-Frame-Options: deny')
    assert.strictEqual(refusal({ xFrameOptions: 'sameorigin' }), 'X-Frame-Options: sameorigin')
    assert.strictEqual(refusal({ xFrameOptions: 'sameorigin' }, 'http://localhost:5173'), '', 'the page is the address itself')
    assert.strictEqual(refusal({ contentSecurityPolicy: "default-src 'self'; frame-ancestors 'none'" }), "Content-Security-Policy: frame-ancestors 'none'")
    assert.strictEqual(refusal({ contentSecurityPolicy: 'frame-ancestors http://192.168.1.44:7340' }), '', 'the list names the page')
    assert.strictEqual(refusal({ contentSecurityPolicy: 'frame-ancestors *.example.com' }), 'Content-Security-Policy: frame-ancestors *.example.com')
    assert.strictEqual(refusal({ contentSecurityPolicy: 'frame-ancestors http:' }), '', 'a scheme source')
    assert.strictEqual(refusal({ contentSecurityPolicy: 'frame-ancestors *', xFrameOptions: 'deny' }), '', 'frame-ancestors outranks X-Frame-Options')
    assert.strictEqual(
      refusal({ contentSecurityPolicy: "frame-ancestors 'self'" }, undefined),
      "Content-Security-Policy: frame-ancestors 'self'",
      'an unknown page',
    )
  })

  it('reads a bare host as http and refuses credentials and other schemes', () => {
    assert.strictEqual(PreviewAddress.normalize('localhost:5173'), 'http://localhost:5173/')
    assert.strictEqual(PreviewAddress.normalize(' https://example.com/a '), 'https://example.com/a')
    assert.strictEqual(PreviewAddress.normalize('http://user:secret@localhost:1/'), undefined)
    assert.strictEqual(PreviewAddress.normalize('file:///etc/passwd'), undefined)
    assert.strictEqual(PreviewAddress.normalize('   '), undefined)
  })
})

/** A dev server stand-in: `/open` answers plainly, `/deny` and `/none` refuse framing the two ways a site does. */
const devServer = Effect.gen(function* () {
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  return yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest

        if (request.url.startsWith('/deny')) return HttpServerResponse.text('no', { headers: { 'x-frame-options': 'DENY' } })
        if (request.url.startsWith('/none')) return HttpServerResponse.text('no', { headers: { 'content-security-policy': "frame-ancestors 'none'" } })
        return HttpServerResponse.text('<!doctype html><title>app</title>', { contentType: 'text/html' })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))
})

describe('processes.probe', () => {
  it.live('answers open, refused with the header, or unreachable, from one request', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const base = yield* devServer
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        const open = yield* kernel.invoke(processesProbe, { url: `${base}/open`, origin: page })
        assert.deepStrictEqual(open, { url: `${base}/open`, verdict: 'open', status: 200, detail: '' })
        const denied = yield* kernel.invoke(processesProbe, { url: `${base}/deny`, origin: page })
        assert.deepStrictEqual([denied.verdict, denied.detail], ['refused', 'X-Frame-Options: deny'])
        const none = yield* kernel.invoke(processesProbe, { url: `${base}/none`, origin: page })
        assert.deepStrictEqual([none.verdict, none.detail], ['refused', "Content-Security-Policy: frame-ancestors 'none'"])
        // Port 1 is reserved (tcpmux) and nothing listens on it on a developer machine or CI: the connection is refused.
        const gone = yield* kernel.invoke(processesProbe, { url: 'http://127.0.0.1:1/', origin: page })
        assert.deepStrictEqual(gone, { url: 'http://127.0.0.1:1/', verdict: 'unreachable', status: null, detail: '' })
        const invalid = yield* kernel.invoke(processesProbe, { url: 'file:///etc/passwd' }).pipe(Effect.flip)
        assert.strictEqual(invalid._tag, 'ProcessRequestInvalid')
      }),
    ),
  )
})
