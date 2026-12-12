import { Schema } from 'effect'

// Both `Schema.Array(…)` calls build (and compile) a schema per call: the module constant is missing.
export const asList = (value: unknown) => Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(value)

export const asStrings = (value: unknown) => Schema.encodeUnknownOption(Schema.Struct({ text: Schema.String }))(value)
