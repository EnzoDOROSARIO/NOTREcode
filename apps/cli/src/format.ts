import { Effect, Schema } from 'effect'

const Json = Schema.fromJsonString(Schema.Unknown)
const parseJson = Schema.decodeUnknownEffect(Json)

/** Pretty JSON for command output; operation outputs are already JSON-encodable (the kernel encoded them). */
const prettyJson = (value: unknown): Effect.Effect<string> => Effect.sync(() => JSON.stringify(value, null, 2))

const compactJson = (value: unknown): Effect.Effect<string> => Effect.sync(() => JSON.stringify(value))

/** `JSON.parse` with a schema decode, so a malformed argv payload is a typed failure, not a defect. */
const parseJsonPayload = (json: string): Effect.Effect<unknown, Schema.SchemaError> => parseJson(json)

const isoTime = (millis: number): string => new Date(millis).toISOString()

/** The command output formats, grouped so the module has one export. */
export const formats = { compactJson, isoTime, parseJsonPayload, prettyJson }
