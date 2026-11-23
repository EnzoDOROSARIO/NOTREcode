import { Effect, type JsonSchema, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import type { AnyOperation, Kind } from '@maocode/kernel'

export const manifestVersion = 1

/** A self-contained JSON Schema resource: `$id` makes `#/$defs/...` resolve against this node when embedded in the manifest. */
export type StandaloneSchema = JsonSchema.JsonSchema & { readonly $schema: string; readonly $id: string }

export interface OperationContract {
  readonly id: string
  readonly kind: Kind
  readonly description?: string
  /** Hash of the wire contract. Changes iff a peer must re-check compatibility. */
  readonly fingerprint: string
  readonly onGenerationChange?: 'keep' | 'restart'
  readonly input: StandaloneSchema
  readonly output: StandaloneSchema
  readonly error?: StandaloneSchema
}

export interface ContractManifest {
  readonly manifestVersion: number
  /** Payloads are the canonical JSON form of each Effect Schema (`Schema.toCodecJson`), which these JSON Schemas describe. */
  readonly encoding: 'effect-canonical-json'
  readonly operations: ReadonlyArray<OperationContract>
}

const standalone = (schema: Schema.Top, id: string): StandaloneSchema => {
  const document = Schema.toJsonSchemaDocument(schema)
  const definitions = Object.keys(document.definitions).length > 0 ? { $defs: document.definitions } : {}
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: id, ...document.schema, ...definitions }
}

// Key order matters for a stable hash; the generator emits keys deterministically, so plain JSON.stringify is enough here.
const fingerprintOf = Effect.fn('contract fingerprint')(function* (parts: unknown) {
  const digest = yield* Digest.Digest
  const hex = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(JSON.stringify(parts)))
  return hex.slice(0, 16)
})

export const operationContract = Effect.fn('contract export')(function* (operation: AnyOperation) {
  const base = `maocode:operation/${operation.id}`
  const input = standalone(operation.input, `${base}/input`)
  const output = standalone(operation.output, `${base}/output`)
  const error = operation.error ? standalone(operation.error, `${base}/error`) : undefined
  return {
    id: operation.id,
    kind: operation.kind,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    fingerprint: yield* fingerprintOf({ id: operation.id, kind: operation.kind, input, output, error }),
    ...(operation.onGenerationChange === undefined ? {} : { onGenerationChange: operation.onGenerationChange }),
    input,
    output,
    ...(error === undefined ? {} : { error }),
  } satisfies OperationContract
})

export const contractManifest = (operations: ReadonlyArray<AnyOperation>) =>
  Effect.map(
    Effect.forEach(
      [...operations].sort((left, right) => left.id.localeCompare(right.id)),
      operationContract,
    ),
    (contracts): ContractManifest => ({ manifestVersion, encoding: 'effect-canonical-json', operations: contracts }),
  )
