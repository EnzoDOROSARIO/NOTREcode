import { Schema } from 'effect'

// The schema is built once, at module scope: decoding it per call compiles nothing new.
const StringList = Schema.Array(Schema.String)
const JsonText = Schema.Struct({ text: Schema.String })

export const asStrings = (value: unknown) => Schema.decodeUnknownOption(StringList)(value)

export const asText = (value: unknown) => Schema.encodeUnknownOption(JsonText)(value)

// A schema a call builds from its own value is not hoistable, so it stays inline.
export const matches = (name: string) => Schema.is(Schema.Literal(name))
