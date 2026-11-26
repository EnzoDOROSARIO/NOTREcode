import { Data } from 'effect'

/**
 * No `@number0/iroh` prebuild exists for this platform (Intel Macs have none, plan §10.7), so the carrier is absent. A
 * typed failure, not a defect: the path ladder reads it and falls back to LAN direct, then the relay.
 */
export class IrohUnavailable extends Data.TaggedError('IrohUnavailable')<{ readonly message: string; readonly hint: string }> {}

/** An iroh endpoint could not bind, a dial or accept failed, or the connection reported no path. Each carries its next step. */
export class IrohCarrierFailed extends Data.TaggedError('IrohCarrierFailed')<{ readonly message: string; readonly hint: string }> {}
