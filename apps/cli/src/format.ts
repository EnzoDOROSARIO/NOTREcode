import { isoTime } from '@notrecode/cli-plugin'
import { Effect, Schema } from 'effect'

const Json = Schema.fromJsonString(Schema.Unknown)
const parseJson = Schema.decodeUnknownEffect(Json)

/** Pretty JSON for command output; operation outputs are already JSON-encodable (the kernel encoded them). */
const prettyJson = <A>(value: A): Effect.Effect<string> => Effect.sync(() => JSON.stringify(value, null, 2))

const compactJson = <A>(value: A): Effect.Effect<string> => Effect.sync(() => JSON.stringify(value))

/** `JSON.parse` with a schema decode, so a malformed argv payload is a typed failure, not a defect. */
const parseJsonPayload = (json: string): Effect.Effect<unknown, Schema.SchemaError> => parseJson(json)

/** The command output formats, grouped so the module has one export (`isoTime` is the CLI layer's, shared with plugins). */
export const formats = { compactJson, isoTime, parseJsonPayload, prettyJson }
