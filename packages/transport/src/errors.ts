import { Effect, Schema } from 'effect'

/** Each transport failure has one recovery path; a construction site may name a more precise one. */
const hint = (text: string) => Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed(text)))

/** The token was refused, or the first frame was not a `Hello`. Reconnecting with the same token cannot help. */
export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()('Unauthenticated', {
  reason: Schema.String,
  hint: hint('Use a token listed in server.tokens (`notre config get server.tokens`), and send it in the first Hello frame (or as Authorization: Bearer).'),
}) {}

/** The connection dropped or could not be opened. A request in flight may or may not have run on the server. */
export class Disconnected extends Schema.TaggedError<Disconnected>()('Disconnected', {
  message: Schema.String,
  hint: hint('Check that `notre serve` runs at that address, then retry; a request in flight may already have run, so check its effect first.'),
}) {}

/** A frame or value did not match the protocol or the operation's Schema: client and server disagree on a contract. */
export class ProtocolError extends Schema.TaggedError<ProtocolError>()('ProtocolError', {
  message: Schema.String,
  /**
   * `version`: no protocol version in common (terminal, reconnecting cannot help). `contract`: this operation's contract
   * fingerprint differs from the server's, so the call was refused before it ran. `overflow`: a version-1 server sent a
   * stream faster than it was consumed and the stream has no cursor to resume from. Absent: an undecodable frame or value.
   */
  kind: Schema.optional(Schema.Literals(['version', 'contract', 'overflow'])),
  hint: hint("Run the same notrecode version on client and server (upgrade @notrecode/sdk to the server's version)."),
}) {}
