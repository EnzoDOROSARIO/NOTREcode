import { assert, describe, it } from '@effect/vitest'
import { artifactsGet, artifactsPut } from '@maocode/artifacts/contracts'
import { Kernel, withInvocation } from '@maocode/kernel'
import { Effect, Layer, Option } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const alice = { participant: { id: 'alice', kind: 'human' as const }, scope: {}, correlationId: 'corr-alice' }

const fetchUrl = (url: string) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).get(url)
    return { status: response.status, type: response.headers['content-type'], bytes: new Uint8Array(yield* response.arrayBuffer) }
  }).pipe(Effect.orDie)

describe('artifact read handles on the server profile', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, platform), { excludeTestServices: true })(it => {
    it.effect('GET /artifacts/<id>?token= serves the bytes; a token for another artifact is 403', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] } })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const running = Option.getOrThrow((yield* Runtime).server)
          const image = yield* kernel.invoke(artifactsPut, { base64: pngBase64, name: 'dot.png' })
          const note = yield* kernel.invoke(artifactsPut, { text: '<script>alert(1)</script>', name: 'x.html', mediaType: 'text/html' })
          const { handle } = yield* kernel.invoke(artifactsGet, { id: image.id })
          const served = yield* fetchUrl(`${running.url}${handle.path}`)
          assert.strictEqual(served.status, 200)
          assert.strictEqual(served.type, 'image/png')
          assert.strictEqual(served.bytes.length, 70)
          const html = yield* kernel.invoke(artifactsGet, { id: note.id })
          const download = yield* fetchUrl(`${running.url}${html.handle.path}`)
          assert.strictEqual(download.type, 'application/octet-stream', 'stored HTML never renders on this origin')
          const wrong = yield* fetchUrl(`${running.url}/artifacts/${encodeURIComponent(note.id)}?token=${encodeURIComponent(handle.token)}`)
          assert.strictEqual(wrong.status, 403)
          const missing = yield* fetchUrl(`${running.url}/artifacts/${encodeURIComponent(image.id)}`)
          assert.strictEqual(missing.status, 400)
        }).pipe(
          withInvocation(alice),
          Effect.provide(
            server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ MAOCODE_HOME: dirs.home, MAOCODE_SECRET_ALICE: 'alice-token' }))),
          ),
        )
      }).pipe(Effect.scoped),
    )
  })
})
