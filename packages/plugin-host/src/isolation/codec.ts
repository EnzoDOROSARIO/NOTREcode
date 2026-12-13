import { WireError } from '@notrecode/kernel/errors'
import { Effect, Option, Schema } from 'effect'

type Json = typeof Schema.Json.Type

/** Tags of the kernel's own errors: they cross as themselves, whatever the operation's error Schema says. */
const kernelTags = new Set(['OperationDenied', 'ApprovalRequired', 'ResolutionError', 'InvalidInput', 'PlanDrift'])

const isTagged = (value: unknown): value is { readonly _tag: string } =>
  typeof value === 'object' && value !== null && '_tag' in value && typeof value._tag === 'string'

const asJson = (value: unknown): Json => Option.getOrElse(Schema.decodeUnknownOption(Schema.Json)(value), () => String(value))

/** Encodes a value with `schema`'s JSON codec; without one the value must already be JSON. */
const encodeValue = <A>(schema: Schema.Top | undefined, value: A): Effect.Effect<Json, Schema.SchemaError> =>
  schema === undefined
    ? Schema.decodeUnknownEffect(Schema.Json)(value)
    : Effect.flatMap(Schema.encodeUnknownEffect(Schema.toCodecJson(Schema.make<Schema.Codec<unknown, unknown>>(schema.ast)))(value), encoded =>
        Schema.decodeUnknownEffect(Schema.Json)(encoded),
      )

/** Decodes a JSON value with `schema`'s JSON codec; without one the JSON passes through. */
const decodeValue = (schema: Schema.Top | undefined, json: Json): Effect.Effect<unknown, Schema.SchemaError> =>
  schema === undefined ? Effect.succeed(json) : Schema.decodeUnknownEffect(Schema.toCodecJson(Schema.make<Schema.Codec<unknown, unknown>>(schema.ast)))(json)

/** A typed failure in its encoded form: kernel errors as themselves, an operation's own with its error Schema. */
const encodeFailure = (schema: Schema.Top | undefined, error: unknown): Effect.Effect<Json> => {
  if (isTagged(error) && kernelTags.has(error._tag))
    return Schema.encodeUnknownEffect(Schema.toCodecJson(WireError))(error).pipe(
      Effect.map(asJson),
      Effect.orElseSucceed(() => asJson(error)),
    )
  if (schema === undefined) return Effect.succeed(asJson(error))
  return encodeValue(schema, error).pipe(Effect.orElseSucceed(() => asJson(error)))
}

/** The inverse of `encodeFailure`; an error it cannot decode stays the raw JSON it arrived as. */
const decodeFailure = (schema: Schema.Top | undefined, json: Json): Effect.Effect<unknown> => {
  if (isTagged(json) && kernelTags.has(json._tag)) return Schema.decodeUnknownEffect(Schema.toCodecJson(WireError))(json).pipe(Effect.orElseSucceed(() => json))
  return decodeValue(schema, json).pipe(Effect.orElseSucceed(() => json))
}

/** Values and typed failures in the JSON form that crosses the isolation bridge. */
export class Codec {
  static readonly encodeValue = encodeValue
  static readonly decodeValue = decodeValue
  static readonly encodeFailure = encodeFailure
  static readonly decodeFailure = decodeFailure
}
