import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { Signature } from 'effect/crypto'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * Where results live. A store maps a key to one JSON entry; the local directory is always read first and the remote one
 * (any server speaking Turborepo's `/v8/artifacts/:hash` API, e.g. ducktors/turborepo-remote-cache over R2 or S3) fills
 * it. Every entry carries the Ed25519 signature of the machine that earned it; a reader trusts only the public keys in
 * `trusted-keys.json`, so a token that can upload is still not enough to plant a pass.
 */

export const Entry = Schema.Struct({
  version: Schema.Literal(1),
  key: Schema.String,
  task: Schema.String,
  ok: Schema.Boolean,
  millis: Schema.Number,
  at: Schema.String,
  /** The last lines of the task's output, so a hit can still show what the run printed. */
  log: Schema.String,
  /** For a test file: the repository files its run imported, so the next lookup can recompute the key. */
  deps: Schema.optional(Schema.Array(Schema.String)),
  signer: Schema.optional(Schema.String),
  signature: Schema.optional(Schema.String),
})
export type Entry = typeof Entry.Type

export const TrustedKeys = Schema.Struct({ keys: Schema.Array(Schema.Struct({ name: Schema.String, publicKey: Schema.String })) })
export type TrustedKeys = typeof TrustedKeys.Type

const decodeEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(Entry))

const encoder = new TextEncoder()
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0))

/** The signed bytes: the entry without its signature, fields in a fixed order. */
const signedBytes = (entry: Entry) =>
  encoder.encode(JSON.stringify([entry.version, entry.key, entry.task, entry.ok, entry.millis, entry.at, entry.log, entry.deps ?? null, entry.signer ?? null]))

export interface Signer {
  readonly name: string
  readonly seed: Uint8Array
}

const sign = Effect.fn('cache entry sign')(function* (input: { readonly entry: Entry; readonly signer: Signer }) {
  const service = yield* Signature.Signature
  const privateKey = yield* Signature.privateKey(Signature.ed25519, input.signer.seed)
  const unsigned = { ...input.entry, signer: input.signer.name }
  const signature = yield* service.sign(privateKey, signedBytes(unsigned))

  return { ...unsigned, signature: toBase64(signature) } satisfies Entry
})

/**
 * The public keys this process has already imported, per base64 text: importing an Ed25519 key is milliseconds, and a
 * typecheck run verifies one entry per unit — 231 of them on 2026-12-08, 10 s of the warm run before this map.
 */
const importedKeys = new Map<string, Signature.PublicKey>()

/** Whether one of the trusted keys signed this entry, under the name it claims. */
const verify = Effect.fn('cache entry verify')(function* (input: { readonly entry: Entry; readonly trusted: TrustedKeys }) {
  const service = yield* Signature.Signature
  const known = input.trusted.keys.find(key => key.name === input.entry.signer)
  if (known === undefined || input.entry.signature === undefined) return false
  const remembered = importedKeys.get(known.publicKey)
  const publicKey = remembered === undefined ? yield* Signature.publicKey(Signature.ed25519, fromBase64(known.publicKey)) : remembered
  if (remembered === undefined) importedKeys.set(known.publicKey, publicKey)
  return yield* service.verify(publicKey, fromBase64(input.entry.signature), signedBytes(input.entry))
})

const generateSigner = Effect.fn('cache signer generate')(function* () {
  const service = yield* Signature.Signature
  const pair = yield* service.generateKeyPair(Signature.ed25519)

  return { seed: toBase64(yield* Signature.toBytes(pair.privateKey)), publicKey: toBase64(yield* Signature.toBytes(pair.publicKey)) }
})

const signerFromSeed = (input: { readonly name: string; readonly seed: string }): Signer => ({ name: input.name, seed: fromBase64(input.seed) })

export interface Store {
  readonly name: string
  /** This host's own disk: the only place a void is read from (`voids.ts`). */
  readonly local: boolean
  readonly get: (key: string) => Effect.Effect<Option.Option<Entry>, never, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>
  /** Keep one entry, and say whether it was kept: a full disk, a refusal or a timeout answers `false`, never an error. */
  readonly put: (entry: Entry) => Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>
  /**
   * Remove one key, and say whether it is gone afterwards: `true` also covers a key this store never held. A store that
   * cannot delete (a read-only token, a server whose wire API has no `DELETE`) answers `false` rather than pretending,
   * so `cache audit --drop` reports what it really removed.
   */
  readonly del: (key: string) => Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>
}

/** Where a local store keeps a key, below its directory. */
const localPath = (key: string) => `${key.slice(0, 2)}/${key}.json`

/** One file per key under `<dir>/<first two hex>/<key>.json`, written through a temporary name so a reader never sees half. */
const localStore = (dir: string): Store => {
  const fileOf = (path: Path.Path, key: string) => path.join(dir, localPath(key))
  return {
    name: `local:${dir}`,
    local: true,
    get: key =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const text = yield* fs.readFileString(fileOf(path, key))

        return Option.some(yield* decodeEntry(text))
      }).pipe(Effect.orElseSucceed(() => Option.none<Entry>())),
    put: entry =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = fileOf(path, entry.key)
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        const temporary = `${file}.${WallClock.randomFloat().toString(36).slice(2)}.tmp`
        yield* fs.writeFileString(temporary, JSON.stringify(entry))
        yield* fs.rename(temporary, file)

        return true
      }).pipe(Effect.orElseSucceed(() => false)),
    del: key =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = fileOf(path, key)
        if (!(yield* fs.exists(file))) return true
        yield* fs.remove(file)

        return true
      }).pipe(Effect.orElseSucceed(() => false)),
  }
}

/**
 * Turborepo's remote cache API: `GET`/`PUT /v8/artifacts/:hash?slug=<team>` with a bearer token. Every call is bounded by
 * its own timeout, so one endpoint taking its time or gone never spends another endpoint's budget: `readTimeoutMs` bounds
 * a `GET`/`DELETE` on this URL alone (5 s by default) and a `PUT` keeps its 10 s.
 */
const httpStore = (input: {
  readonly url: string
  readonly token: string
  readonly team: string
  readonly canWrite: boolean
  readonly readTimeoutMs?: number | undefined
}): Store => {
  const readTimeout = input.readTimeoutMs ?? 5_000
  const urlOf = (key: string) => `${input.url.replace(/\/+$/u, '')}/v8/artifacts/${key}?slug=${encodeURIComponent(input.team)}`
  return {
    name: `http:${input.url}`,
    local: false,
    get: key =>
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient
        const response = yield* client.execute(HttpClientRequest.get(urlOf(key)).pipe(HttpClientRequest.bearerToken(input.token)))

        if (response.status !== 200) return Option.none<Entry>()
        return Option.some(yield* decodeEntry(yield* response.text))
      }).pipe(
        Effect.timeout(readTimeout),
        Effect.orElseSucceed(() => Option.none<Entry>()),
      ),
    put: entry =>
      input.canWrite
        ? Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient
            const response = yield* client.execute(
              HttpClientRequest.put(urlOf(entry.key)).pipe(
                HttpClientRequest.bearerToken(input.token),
                HttpClientRequest.setHeader('x-artifact-duration', String(Math.round(entry.millis))),
                HttpClientRequest.bodyUint8Array(encoder.encode(JSON.stringify(entry)), 'application/octet-stream'),
              ),
            )

            return response.status >= 200 && response.status < 300
          }).pipe(
            Effect.timeout('10 seconds'),
            Effect.orElseSucceed(() => false),
          )
        : Effect.succeed(false),
    // `DELETE /v8/artifacts/:hash` is the one verb Turborepo's API does not fix: a store that answers `405` (the R2
    // Worker and the mounted route do today) is reported as a refusal, never as a removal.
    del: key =>
      input.canWrite
        ? Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient
            const response = yield* client.execute(HttpClientRequest.make('DELETE')(urlOf(key)).pipe(HttpClientRequest.bearerToken(input.token)))

            return response.status === 200 || response.status === 202 || response.status === 204 || response.status === 404
          }).pipe(
            Effect.timeout(readTimeout),
            Effect.orElseSucceed(() => false),
          )
        : Effect.succeed(false),
  }
}

export type Trust = 'any' | 'signed'

interface Lookup {
  readonly entry: Entry
  readonly from: string
}

/**
 * Read local first, then every remote at once: a read answers from whichever endpoint holds a trusted entry, and each
 * endpoint spends only its own timeout, so a coordinator that is down costs one bounded wait, never a hit. A remote hit is
 * copied into the local store.
 *
 * With `trust: 'signed'` (a gate) an entry counts only when a trusted key signed it; `any` (a developer's inner loop) also
 * takes the unsigned entries this machine wrote for itself, and only from its local store: an unsigned remote entry is
 * never authority.
 */
const lookup = Effect.fn('cache lookup')(function* (input: {
  readonly stores: ReadonlyArray<Store>
  readonly key: string
  readonly trust: Trust
  readonly trusted: TrustedKeys
}) {
  const probe = (store: Store, index: number) =>
    Effect.gen(function* () {
      const found = yield* store.get(input.key)
      if (Option.isNone(found) || found.value.key !== input.key || !found.value.ok) return Option.none<Lookup>()
      const signed = yield* verify({ entry: found.value, trusted: input.trusted }).pipe(Effect.orElseSucceed(() => false))

      const accepted = signed || (input.trust === 'any' && index === 0 && found.value.signature === undefined)
      return accepted ? Option.some({ entry: found.value, from: store.name } satisfies Lookup) : Option.none<Lookup>()
    })
  const [local, ...remotes] = input.stores
  if (local !== undefined) {
    const found = yield* probe(local, 0)
    if (Option.isSome(found)) return found
  }
  const answers = yield* Effect.forEach(remotes, store => probe(store, 1), { concurrency: 'unbounded' })
  const hit = answers.find(Option.isSome)
  if (hit === undefined) return Option.none<Lookup>()
  yield* local?.put(hit.value.entry) ?? Effect.void

  return hit
})

/** Signing, the two backends and the trusted lookup, in one namespace. */
export const Stores = { sign, verify, generateSigner, signerFromSeed, localStore, localPath, httpStore, lookup } as const
