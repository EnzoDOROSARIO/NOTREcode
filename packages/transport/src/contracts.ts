import type { AnyOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

/**
 * Operation contracts as JSON Schema with a fingerprint (ported from `poc/interop`, moved here from
 * `@maocode/language-host/manifest`, which re-exports it): the compatibility key `operations.contracts` serves and the
 * transport handshake compares. Browser-safe: Effect Schema and SHA-256 only (WebCrypto where the page has it).
 */
export const OperationContract = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['query', 'mutation', 'stream', 'subscription']),
  description: Schema.optionalKey(Schema.String),
  /** Hash of the wire contract: changes iff a peer or a plugin in another language must re-check compatibility. */
  fingerprint: Schema.String,
  /** Self-contained JSON Schema (draft 2020-12) resources: `$defs` resolve against each document's root. */
  input: Schema.JsonObject,
  output: Schema.JsonObject,
  error: Schema.optionalKey(Schema.JsonObject),
})
export type OperationContract = typeof OperationContract.Type

/** The manifest as a Schema, so it crosses every channel as the output of `operations.contracts`. */
export const ContractManifestSchema = Schema.Struct({
  manifestVersion: Schema.Literal(1),
  /** Payloads are the canonical JSON form of each Effect Schema (`Schema.toCodecJson`), which these JSON Schemas describe. */
  encoding: Schema.Literal('effect-canonical-json'),
  operations: Schema.Array(OperationContract),
})
export type ContractManifest = typeof ContractManifestSchema.Type

const jsonObject = Schema.decodeUnknownSync(Schema.JsonObject)

/** No `$id`: the language host rebuilds these documents, and Effect's importer resolves `$defs` only at the root. */
const standalone = (schema: Schema.Top) => {
  const document = Schema.toJsonSchemaDocument(schema)
  const definitions = Object.keys(document.definitions).length > 0 ? { $defs: document.definitions } : {}
  return jsonObject({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema, ...definitions })
}

// The generator emits keys deterministically, so plain JSON.stringify is a stable hash input.
const encoder = new TextEncoder()
const hex = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/**
 * The fingerprint hex, over WebCrypto where the context has it. A page opened over plain HTTP from a LAN or tailnet
 * address has no `crypto.subtle`: it fetches the pure implementation (`sha256.ts`, a chunk of its own) then, so the
 * ~4 kB fallback is not in every boot. Both produce the same hex, so fingerprints never drift by context.
 */
const fingerprintHex = (text: string): Effect.Effect<string> =>
  Effect.suspend(() => {
    const subtle = globalThis.crypto?.subtle
    if (subtle === undefined) return Effect.promise(() => import('./sha256.ts')).pipe(Effect.flatMap(module => module.sha256Hex(text, undefined)))
    return Effect.promise(async () => hex(new Uint8Array(await subtle.digest('SHA-256', encoder.encode(text)))))
  })

const fingerprintOf = Effect.fn('contract fingerprint')(function* (parts: typeof Schema.JsonObject.Type) {
  const digestHex = yield* fingerprintHex(JSON.stringify(parts))
  return digestHex.slice(0, 16)
})

const contractOf = Effect.fn('contract export')(function* (operation: AnyOperation) {
  const input = standalone(operation.input)
  const output = standalone(operation.output)
  const error = operation.error === undefined ? undefined : standalone(operation.error)
  return {
    id: operation.id,
    kind: operation.kind,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    fingerprint: yield* error === undefined
      ? fingerprintOf({ id: operation.id, kind: operation.kind, input, output })
      : fingerprintOf({ id: operation.id, kind: operation.kind, input, output, error }),
    input,
    output,
    ...(error === undefined ? {} : { error }),
  } satisfies OperationContract
})

/**
 * The language-neutral description of operations: JSON Schema draft 2020-12 per input, output and error, with a
 * fingerprint as the compatibility key. What a plugin in another language reads to call or implement an operation,
 * and the same documents its hello sends back.
 */
export const contractManifest = (operations: ReadonlyArray<AnyOperation>) =>
  Effect.map(
    Effect.forEach(
      [...operations].sort((left, right) => left.id.localeCompare(right.id)),
      contractOf,
    ),
    (contracts): ContractManifest => ({ manifestVersion: 1, encoding: 'effect-canonical-json', operations: contracts }),
  )

/** Fingerprints are pure in the definition object, so each one is computed once per process. */
const fingerprints = new WeakMap<AnyOperation, string>()

/** The contract fingerprint of one operation, as `operations.contracts` reports it; cached per definition. */
export const contractFingerprint = (operation: AnyOperation): Effect.Effect<string> => {
  const cached = fingerprints.get(operation)
  if (cached !== undefined) return Effect.succeed(cached)
  return contractOf(operation).pipe(
    Effect.map(contract => {
      fingerprints.set(operation, contract.fingerprint)
      return contract.fingerprint
    }),
  )
}
