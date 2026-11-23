import { Schema } from 'effect'

/** The token was refused, or the first frame was not a `Hello`. Reconnecting with the same token cannot help. */
export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()('Unauthenticated', { reason: Schema.String }) {}

/** The connection dropped or could not be opened. A request in flight may or may not have run on the server. */
export class Disconnected extends Schema.TaggedError<Disconnected>()('Disconnected', { message: Schema.String }) {}

/** A frame or value did not match the protocol or the operation's Schema: client and server disagree on a contract. */
export class ProtocolError extends Schema.TaggedError<ProtocolError>()('ProtocolError', { message: Schema.String }) {}
