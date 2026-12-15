import { Schema } from 'effect'

/**
 * A subscriber fell further behind than the topic retains: events after `missedFrom - 1` up to and including
 * `resumeCursor` are gone for it, and delivery continues after `resumeCursor`. Offsets are bus offsets, not domain
 * cursors: the operation that owns the feed reconciles from its own store (re-reads after its last domain cursor or
 * re-sends a snapshot), so a lag costs a re-read, never memory.
 */
export const BusLagged = Schema.TaggedStruct('Lagged', {
  missedFrom: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  resumeCursor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type BusLagged = typeof BusLagged.Type
