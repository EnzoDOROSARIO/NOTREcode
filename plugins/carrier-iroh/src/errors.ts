import { Schema } from 'effect'

/**
 * No `@number0/iroh` prebuild exists for this platform (Intel Macs have none, plan §10.7), or the binding threw while it
 * loaded, so the carrier is absent. A typed failure, not a defect: the path ladder reads it and falls back to LAN direct,
 * then the relay.
 */
export class IrohUnavailable extends Schema.TaggedError<IrohUnavailable>()('IrohUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** An iroh endpoint could not bind, a dial or accept failed, or the connection reported no path. Each carries its next step. */
export class IrohCarrierFailed extends Schema.TaggedError<IrohCarrierFailed>()('IrohCarrierFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}
