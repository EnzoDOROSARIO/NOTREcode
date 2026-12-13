import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer } from 'effect'
import { Digest, Mac, SecureRandom } from 'effect/crypto'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { signRequest } from '../src/sigv4.ts'

/** Look-alike credentials: the test server checks the signature, so nothing here is anyone's real key. */
export const testCredentials = { accessKeyId: 'AKIDEXAMPLE-TEST', secretAccessKey: 'test-secret-access-key/not-real' }

export const testCrypto = Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(Layer.provide(SecureRandom.layerWebCrypto))

const emptySha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

/**
 * A real S3-compatible HTTP server on a loopback socket, started by the test: objects in a Map, every request's SigV4
 * `Authorization` recomputed from the received method, path, `Host`, `X-Amz-Date` and `x-amz-content-sha256` and compared
 * with the header (a wrong signature is a 403, as R2 answers). No mock: the store under test speaks HTTP to it through
 * `HttpClient`.
 */
export const s3Server = (options: { readonly accessKeyId: string; readonly secretAccessKey: string }) =>
  Effect.gen(function* () {
    const objects = new Map<string, Uint8Array>()
    const requests: Array<{ readonly method: string; readonly path: string; readonly payloadHash: string }> = []
    const context = yield* Layer.build(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, testCrypto))
    const endpoint = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const host = request.headers['host'] ?? ''
          const authorization = request.headers['authorization'] ?? ''
          // The signed header list is what the client claims it signed; verify with exactly those, never with extras.
          const signedHeaderNames = /SignedHeaders=([^,]+)/u.exec(authorization)?.[1]?.split(';') ?? []
          const signedHeaders = Object.fromEntries(signedHeaderNames.map(name => [name, request.headers[name.toLowerCase()] ?? '']))
          const payloadHash = signedHeaders['x-amz-content-sha256'] ?? emptySha256
          requests.push({ method: request.method, path: request.url, payloadHash })
          const expected =
            signedHeaderNames.length === 0
              ? ''
              : yield* signRequest({
                  method: request.method,
                  url: new URL(`http://${host}${request.url}`),
                  headers: signedHeaders,
                  payloadHash,
                  region: 'auto',
                  service: 's3',
                  ...options,
                  now: new Date('2026-01-01T00:00:00Z'),
                })
          if (expected === '' || expected.headers['authorization'] !== authorization) return HttpServerResponse.text('SignatureDoesNotMatch', { status: 403 })
          if (request.method === 'PUT') {
            objects.set(request.url, new Uint8Array(yield* request.arrayBuffer))
            return HttpServerResponse.empty({ status: 200 })
          }

          if (request.method === 'DELETE') return HttpServerResponse.empty({ status: objects.delete(request.url) ? 204 : 404 })
          const bytes = objects.get(request.url)
          return bytes === undefined
            ? HttpServerResponse.text('NoSuchKey', { status: 404 })
            : HttpServerResponse.uint8Array(bytes, { contentType: 'application/octet-stream' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { endpoint, objects, requests }
  })
