import { Effect, Schema } from 'effect'

/** Each transport failure has one recovery path; a construction site may name a more precise one. */
const hint = (text: string) => Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed(text)))

/** The token was refused, or the first frame was not a `Hello`. Reconnecting with the same token cannot help. */
export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()('Unauthenticated', {
  reason: Schema.String,
  hint: hint("Use a token listed in server.tokens of the server's config.json, and send it in the first Hello frame (or as Authorization: Bearer)."),
}) {}

/** The connection dropped or could not be opened. A request in flight may or may not have run on the server. */
export class Disconnected extends Schema.TaggedError<Disconnected>()('Disconnected', {
  message: Schema.String,
  hint: hint('Check that `mao serve` runs at that address, then retry; a request in flight may already have run, so check its effect first.'),
}) {}

/** A frame or value did not match the protocol or the operation's Schema: client and server disagree on a contract. */
export class ProtocolError extends Schema.TaggedError<ProtocolError>()('ProtocolError', {
  message: Schema.String,
  hint: hint("Run the same maocode version on client and server (upgrade @maocode/sdk to the server's version)."),
}) {}
