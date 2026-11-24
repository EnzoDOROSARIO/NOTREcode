import type { AnyOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { Digest } from 'effect/crypto'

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
const fingerprintOf = Effect.fn('contract fingerprint')(function* (parts: { readonly [key: string]: unknown }) {
  const digest = yield* Digest.Digest
  const hex = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(JSON.stringify(parts)))
  return hex.slice(0, 16)
})

const contractOf = Effect.fn('contract export')(function* (operation: AnyOperation) {
  const input = standalone(operation.input)
  const output = standalone(operation.output)
  const error = operation.error === undefined ? undefined : standalone(operation.error)
  return {
    id: operation.id,
    kind: operation.kind,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    fingerprint: yield* fingerprintOf({ id: operation.id, kind: operation.kind, input, output, error }),
    input,
    output,
    ...(error === undefined ? {} : { error }),
  } satisfies OperationContract
})

/**
 * The language-neutral description of operations (ported from `poc/interop`): JSON Schema draft 2020-12 per input,
 * output and error, with a fingerprint as the compatibility key. What a plugin in another language reads to call or
 * implement an operation, and the same documents its hello sends back.
 */
export const contractManifest = (operations: ReadonlyArray<AnyOperation>) =>
  Effect.map(
    Effect.forEach(
      [...operations].sort((left, right) => left.id.localeCompare(right.id)),
      contractOf,
    ),
    (contracts): ContractManifest => ({ manifestVersion: 1, encoding: 'effect-canonical-json', operations: contracts }),
  )
