import { Data, type Effect, Schema } from 'effect'

/**
 * How the records of one end-to-end channel travel between a device and the installation, reported to both sides. The
 * relay reports the WebSocket URL it fronts; the LAN and iroh carriers of the path ladder report their own kind.
 */
export const CarrierPath = Schema.Struct({
  /** The transport family: the relay's WebSocket, a LAN WebSocket, or iroh direct / through an iroh relay. */
  kind: Schema.Literals(['relay', 'lan', 'iroh-direct', 'iroh-relayed']),
  /** Where the records transit, such as `wss://relay.example.com`; what a person reads to know the path. */
  via: Schema.String,
})
export type CarrierPath = typeof CarrierPath.Type

/** The carrier ended: no more records, and the code its peer or transport closed it with. */
export class CarrierClosed extends Data.TaggedError('CarrierClosed')<{ readonly code: number; readonly reason: string }> {}

/** The carrier delivered something that is not a record of the end-to-end channel. */
export class CarrierMalformed extends Data.TaggedError('CarrierMalformed')<{ readonly message: string }> {}

/** A record the carrier could not hand to its peer. */
export class CarrierWriteFailed extends Data.TaggedError('CarrierWriteFailed')<{ readonly message: string }> {}

/**
 * One open carrier: opaque records to and from one peer, plus the path both sides show. The end-to-end channel
 * (`channel.ts`) runs unchanged over any carrier; the relay WebSocket is the first implementation (`client.ts` dials
 * it, `host.ts` serves one per device). A carrier never sees a key, a token or a plaintext frame.
 */
export interface Carrier {
  readonly path: CarrierPath
  /** The next record from the peer, or why the carrier ended. */
  readonly receive: Effect.Effect<Uint8Array, CarrierClosed | CarrierMalformed>
  /** Hands one record to the peer. */
  readonly send: (record: Uint8Array) => Effect.Effect<void, CarrierWriteFailed>
}
