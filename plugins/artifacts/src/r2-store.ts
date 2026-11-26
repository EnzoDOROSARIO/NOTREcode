import { Effect, Layer, Option } from 'effect'
import { Digest, Mac } from 'effect/crypto'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { ArtifactStore, BlobStoreFailure } from './blob-store.ts'
import { signRequest } from './sigv4.ts'

/** Resolved credentials: the plugin reads `secret:` references, so a reference never reaches the store. */
interface R2Credentials {
  readonly accessKeyId: string
  readonly secretAccessKey: string
}

interface R2ArtifactStoreOptions {
  /** `https://<accountId>.r2.cloudflarestorage.com`, or a test server speaking the S3 API. */
  readonly endpoint: string
  readonly bucket: string
  /** Key prefix inside the bucket, e.g. `artifacts/`; the object key is `<prefix><sha256 hex>`. */
  readonly prefix: string
  /** The resolved key pair. The plugin resolves the `secret:` references before it builds this layer. */
  readonly credentials: Effect.Effect<R2Credentials>
  /** The time a request is signed at. Default the wall clock; tests pass a fixed one. */
  readonly now?: (() => Date) | undefined
}

/** R2 signs in the `auto` region; the S3 API it implements is `s3`. */
const region = 'auto'
const service = 's3'

const failure = (operation: BlobStoreFailure['operation'], key: string, message: string) => new BlobStoreFailure({ operation, key, message })

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Bytes in a Cloudflare R2 bucket (or any S3-compatible endpoint) behind `ArtifactStore`, signed with SigV4 over
 * `effect/crypto` and sent with `effect/http`. Keys are content-addressed, so a write is a plain PUT and a read is a GET by
 * `<prefix><sha256 hex>`; a missing key reads as none and removes as already gone. A failure carries the operation, the
 * key and the status: never the response body, never the credentials.
 */
export const r2ArtifactStore = (options: R2ArtifactStoreOptions): Layer.Layer<ArtifactStore, never, HttpClient.HttpClient | Digest.Digest | Mac.Mac> =>
  Layer.effect(
    ArtifactStore,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const digest = yield* Digest.Digest
      const mac = yield* Mac.Mac
      const credentials = yield* options.credentials
      const now = options.now ?? (() => new Date())
      const base = options.endpoint.replace(/\/+$/u, '')
      const emptyPayloadHash = yield* digest.digestHex(Digest.sha256, new Uint8Array())
      const objectUrl = (key: string) => `${base}/${options.bucket}/${options.prefix}${key.slice(key.indexOf(':') + 1)}`

      /** Runs an operation with the services the layer was built with, so the exposed methods need nothing from a caller. */
      const withServices = <A, E>(effect: Effect.Effect<A, E, Digest.Digest | Mac.Mac | HttpClient.HttpClient>) =>
        effect.pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.provideService(Digest.Digest, digest), Effect.provideService(Mac.Mac, mac))

      const send = Effect.fn('r2 send')(function* (
        operation: BlobStoreFailure['operation'],
        method: 'GET' | 'PUT' | 'DELETE',
        key: string,
        payloadHash: string,
        body?: Uint8Array | undefined,
      ) {
        const url = objectUrl(key)
        const signed = yield* signRequest({
          method,
          url,
          headers: { 'x-amz-content-sha256': payloadHash },
          payloadHash,
          region,
          service,
          ...credentials,
          now: now(),
        }).pipe(Effect.mapError(error => failure(operation, key, `the request could not be signed: ${messageOf(error)}`)))
        const unsignedBody = HttpClientRequest.make(method)(url).pipe(HttpClientRequest.setHeaders(signed.headers))
        const request = body === undefined ? unsignedBody : unsignedBody.pipe(HttpClientRequest.bodyUint8Array(body))
        return yield* http
          .execute(request)
          .pipe(Effect.mapError(error => failure(operation, key, `the R2/S3 endpoint could not be reached: ${messageOf(error)}`)))
      })

      return {
        kind: 'r2',
        write: (key, bytes) =>
          withServices(
            Effect.gen(function* () {
              const payloadHash = yield* digest.digestHex(Digest.sha256, bytes)
              const response = yield* send('write', 'PUT', key, payloadHash, bytes)
              if (response.status < 300) return
              return yield* failure('write', key, `the R2/S3 endpoint answered ${response.status} to a PUT`)
            }),
          ),
        read: key =>
          withServices(
            Effect.gen(function* () {
              const response = yield* send('read', 'GET', key, emptyPayloadHash)
              if (response.status === 404) return Option.none<Uint8Array>()
              if (response.status >= 300) return yield* failure('read', key, `the R2/S3 endpoint answered ${response.status} to a GET`)
              return Option.some(new Uint8Array(yield* response.arrayBuffer.pipe(Effect.mapError(error => failure('read', key, messageOf(error))))))
            }),
          ),
        remove: key =>
          withServices(
            Effect.gen(function* () {
              const response = yield* send('delete', 'DELETE', key, emptyPayloadHash)
              if (response.status < 300 || response.status === 404) return
              return yield* failure('delete', key, `the R2/S3 endpoint answered ${response.status} to a DELETE`)
            }),
          ),
      }
    }),
  )
