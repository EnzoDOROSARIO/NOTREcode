import type { KernelShape } from '@maocode/kernel'
import { Duration, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'

/**
 * The gate's half of the shared result cache (chunk 4 of
 * [plans/work/remote-cache.v2026-11-29.md](plans/work/remote-cache.v2026-11-29.md)): before a batch runs the project checks
 * on its stacked tree, it asks the cache whether some machine already earned a signed pass for that tree, and skips the
 * checks that did. Without this file an identical second batch reruns every check it already proved.
 *
 * The seam is the operations' ids, never the cache package: `cache.get` is called through the kernel like any other
 * caller would, so a queue wired before, after or without `@maocode/cache` loaded still compiles and runs — a kernel
 * without it simply runs every check. The trust rules are `tooling/cache`'s, restated here because a gate may not
 * import a tool: an entry counts only when a key listed in the project's `tooling/cache/trusted-keys.json` signed
 * exactly its bytes, the key is the one this stack and check derive, and the entry says it passed.
 */

/** Bumped whenever the key's shape changes, so a key written by an older queue never matches a newer one. */
const passKeyVersion = 'iq1'

const encoder = new TextEncoder()

/** The bytes a signature or a public key is carried in, decoded from the base64 `tooling/cache` stores. */
const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0))

/**
 * One entry as `tooling/cache/store.ts` writes it. The field list is the prototype's on purpose: the signature covers
 * these fields in this order, so a body written by `tooling/cache` verifies here and a body written here verifies there.
 * The test signs with `Stores.sign`, which is what keeps the two in step.
 */
const PassEntry = Schema.Struct({
  version: Schema.Literal(1),
  key: Schema.String,
  task: Schema.String,
  ok: Schema.Boolean,
  millis: Schema.Number,
  at: Schema.String,
  log: Schema.String,
  deps: Schema.optional(Schema.Array(Schema.String)),
  signer: Schema.optional(Schema.String),
  signature: Schema.optional(Schema.String),
})
type PassEntry = typeof PassEntry.Type

const decodePassEntry = Schema.decodeUnknownOption(Schema.fromJsonString(PassEntry))

/** The signed bytes: the entry without its signature, fields in a fixed order (`tooling/cache/store.ts`'s `signedBytes`). */
const signedBytes = (entry: PassEntry) =>
  encoder.encode(JSON.stringify([entry.version, entry.key, entry.task, entry.ok, entry.millis, entry.at, entry.log, entry.deps ?? null, entry.signer ?? null]))

/** One key `trusted-keys.json` (or a test) enrols: the name inside the signed bytes and the base64 public half. */
const TrustedPassKey = Schema.Struct({ name: Schema.String, publicKey: Schema.String })
export type TrustedPassKey = typeof TrustedPassKey.Type

/** `tooling/cache/trusted-keys.json`: the keys a project enrols, reviewed like code in the project they belong to. */
const TrustedKeysDocument = Schema.Struct({ keys: Schema.Array(TrustedPassKey) })
const decodeTrustedKeys = Schema.decodeUnknownOption(Schema.fromJsonString(TrustedKeysDocument))

/** Where a project enrols the keys whose passes its gate accepts, relative to the project root. */
const trustedPassKeysFile = 'tooling/cache/trusted-keys.json'

/**
 * The keys the project at `project` enrols, or none: no file, one that does not decode, or a process with no filesystem
 * all mean no pass counts, so the gate runs every check. A read never fails a landing, which is why the answer is a list
 * and not an error.
 */
export const readTrustedPassKeys = (project: string): Effect.Effect<ReadonlyArray<TrustedPassKey>> =>
  Effect.gen(function* () {
    const [files, path] = yield* Effect.all([Effect.serviceOption(FileSystem.FileSystem), Effect.serviceOption(Path.Path)])
    if (Option.isNone(files) || Option.isNone(path) || project.trim().length === 0) return []
    const text = yield* files.value.readFileString(path.value.join(project, trustedPassKeysFile)).pipe(Effect.option)
    return Option.match(text, {
      onNone: () => [],
      onSome: content => Option.match(decodeTrustedKeys(content), { onNone: () => [], onSome: document => document.keys }),
    })
  })

/** One stored entry as `cache.get` answers it: the body byte for byte, because a signature covers those bytes. */
const StoredEntry = Schema.Struct({ key: Schema.String, body: Schema.String, storedAt: Schema.Number })

/** A check a signed pass already proved for this tree: what the entry's note names, and who proved it. */
type CachedPass = {
  readonly checkId: string
  /** The machine whose enrolled key signed it. */
  readonly signer: string
  /** When that machine ran the check. */
  readonly at: string
}

/**
 * The gate's answer, as data so a batch run can carry it in its output: the checks it may skip, the checks it must run,
 * and the one line the entry's note says.
 */
type CacheConsulted = {
  readonly cached: ReadonlyArray<CachedPass>
  readonly run: ReadonlyArray<string>
  /** `typecheck (signed by m1, …) came from the shared cache: the gate skipped it`; null when nothing was cached. */
  readonly note: string | null
  /** Why the cache could not be read, when it could not: every check runs and the caller logs this instead of the note. */
  readonly trouble: string | null
}

export class CacheConsultUnavailable extends Schema.TaggedError<CacheConsultUnavailable>()('CacheConsultUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export interface CacheConsultInput {
  readonly kernel: KernelShape
  /**
   * The stacked tree the batch is about to gate: an id that moves with its content, so a pass answers only for bytes it
   * ran on. `workspaces.stack` reports the tip's commit (`topCommit`) and no tree id, so the queue passes that: narrower
   * than a tree id (a commit also hashes its parents and its dates), which costs hits and never serves a wrong one. An
   * empty id means the caller has no tree to ask about.
   */
  readonly treeHash: string
  /** The check ids the gate would run, in declared order. */
  readonly checks: ReadonlyArray<string>
  /** The keys a pass may be signed by: `trusted-keys.json`. Empty means no pass counts. */
  readonly trusted: ReadonlyArray<TrustedPassKey>
}

/** The WebCrypto layers the key and the signature need: built here, because a plugin cannot assume the process provides them. */
const crypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

/**
 * The key a pass for this stacked tree and check is stored under: a content hash of both, so it survives a restart, a
 * rebase that changes nothing and a different machine, and so `cache.put` of the same run overwrites its own verdict
 * instead of growing the store. Hex digits and a dash keep it inside the cache's key grammar.
 */
export const passKey = Effect.fn('integration queue cache key')(function* (input: { readonly treeHash: string; readonly checkId: string }) {
  const digest = yield* Digest.Digest
  const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(`${passKeyVersion}\n${input.treeHash}\n${input.checkId}`))
  return `${passKeyVersion}-${hash}`
})

/**
 * Whether one stored body is a pass for this key and check, signed by a key the caller trusts. Every reason to say no is
 * a miss, never an error: a moved key, a body from a stranger, a body whose signature does not cover it, a failure, and
 * an entry whose own `key` or `task` field disagrees with the lookup are all "this proves nothing".
 */
const cachedPass = Effect.fn('integration queue cache pass')(function* (input: {
  readonly body: string
  readonly key: string
  readonly checkId: string
  readonly trusted: ReadonlyArray<TrustedPassKey>
}) {
  const decoded = decodePassEntry(input.body)
  if (Option.isNone(decoded)) return Option.none<CachedPass>()
  const entry = decoded.value
  if (entry.key !== input.key || entry.task !== input.checkId || !entry.ok) return Option.none<CachedPass>()
  const signer = entry.signer
  const signature = entry.signature
  if (signer === undefined || signature === undefined) return Option.none<CachedPass>()
  const known = input.trusted.find(key => key.name === signer)
  if (known === undefined) return Option.none<CachedPass>()
  const service = yield* Signature.Signature
  const valid = yield* Effect.gen(function* () {
    const publicKey = yield* Signature.publicKey(Signature.ed25519, fromBase64(known.publicKey))
    return yield* service.verify(publicKey, fromBase64(signature), signedBytes(entry))
  }).pipe(Effect.orElseSucceed(() => false))
  return valid ? Option.some({ checkId: entry.task, signer, at: entry.at } satisfies CachedPass) : Option.none<CachedPass>()
})

/** The line the entry's note carries: which checks came from the cache, and that the gate skipped them. */
const cacheNote = (cached: ReadonlyArray<CachedPass>): string | null =>
  cached.length === 0
    ? null
    : `${cached.map(pass => `${pass.checkId} (signed by ${pass.signer}, ${pass.at})`).join(', ')} came from the shared cache: the gate skipped ${cached.length === 1 ? 'it' : 'them'}`

/** What a failed `cache.get` tells the reader: its tag and hint, or its message when it carries none. */
const ErrorInfo = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
const decodeErrorInfo = Schema.decodeUnknownOption(ErrorInfo)

const describeFailure = (error: unknown) =>
  Option.match(decodeErrorInfo(error), {
    onNone: () => String(error),
    onSome: info => {
      const detail = info.hint ?? info.message
      return detail === undefined ? (info._tag ?? 'Error') : `${info._tag ?? 'Error'}: ${detail}`
    },
  })

/**
 * How long the whole consultation may wait on the shared cache, however many checks the gate selected: one budget, not
 * one per check, so a store that accepts a request and never answers costs a landing this wait and not a multiple of it.
 * It is a bound on an optional optimisation — the checks run either way — so it stays short.
 */
const consultBudget = Duration.seconds(2)

/** What the caller logs when the cache never answered inside `consultBudget`: one line, whatever the check count. */
const silentCache = 'the shared cache did not answer within 2s'

const consult = Effect.fn('integration queue cache consult')(function* (input: CacheConsultInput) {
  const treeHash = input.treeHash.trim()
  if (treeHash.length === 0)
    return yield* new CacheConsultUnavailable({
      message: 'the batch has no stacked tree to consult the shared cache about',
      hint: 'Pass the stack tip’s tree id (`git rev-parse <commit>^{tree}` on a git base); a target that cannot stack has no tree to ask about, so it lands one entry at a time.',
    })
  const everyCheck = [...input.checks]
  if (Option.isNone(yield* Effect.option(input.kernel.operation('cache.get'))))
    return { cached: [], run: everyCheck, note: null, trouble: null } satisfies CacheConsulted

  const read = yield* Effect.option(
    Effect.forEach(
      input.checks,
      checkId =>
        Effect.gen(function* () {
          const key = yield* passKey({ treeHash, checkId })
          const answer = yield* Effect.result(input.kernel.invokeEncoded('cache.get', { key }))
          if (answer._tag === 'Failure')
            return { checkId, pass: Option.none<CachedPass>(), trouble: `the shared cache did not answer: ${describeFailure(answer.failure)}` }
          const stored = Schema.decodeUnknownOption(StoredEntry)(answer.success)
          if (Option.isNone(stored)) return { checkId, pass: Option.none<CachedPass>(), trouble: null }
          const pass = yield* cachedPass({ body: stored.value.body, key, checkId, trusted: input.trusted })
          return { checkId, pass, trouble: null }
        }),
      { concurrency: 'unbounded' },
    ).pipe(Effect.timeout(consultBudget)),
  )
  // A cache that never answered proves nothing about any check, so every one of them runs. An interruption of the gate
  // is not this: it propagates, and a cancelled landing never reads as a lookup that timed out.
  if (Option.isNone(read)) return { cached: [], run: everyCheck, note: null, trouble: silentCache } satisfies CacheConsulted
  const consulted = read.value

  const cached = consulted.flatMap(entry => (Option.isSome(entry.pass) ? [entry.pass.value] : []))
  const run = consulted.filter(entry => Option.isNone(entry.pass)).map(entry => entry.checkId)
  return {
    cached,
    run,
    note: cacheNote(cached),
    trouble: consulted.find(entry => entry.trouble !== null)?.trouble ?? null,
  } satisfies CacheConsulted
})

/**
 * The checks a trusted machine already proved for this stacked tree, and the ones the gate still runs. Every check the
 * cache cannot answer for runs: a miss, a cache plugin nobody loaded and a store that cannot be read all mean "run it",
 * so a broken or absent cache costs time and never a landing. `trouble` names the first read that failed, or the one
 * budget (`consultBudget`) the whole consultation spent on a cache that never answered, so the caller logs it once
 * instead of hiding a misconfigured cache behind a slow gate; `note` is the line the entry's park or landing report says.
 *
 * The WebCrypto layers the key and the signature need are provided here: one build per call, and a call happens once per
 * batch gate.
 */
export const consultChecks = (input: CacheConsultInput) => consult(input).pipe(Effect.provide(crypto))
