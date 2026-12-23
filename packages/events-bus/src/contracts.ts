import { Schema } from 'effect'

/**
 * A subscriber fell further behind than the topic retains: events after `missedFrom - 1` up to and including
 * `resumeCursor` are gone for it, and delivery continues after `resumeCursor`. Offsets are bus offsets, not domain
 * cursors: the operation that owns the feed reconciles from its own store (re-reads after its last domain cursor or
 * re-sends a snapshot), so a lag costs a re-read, never memory.
 *
 * `restarted` says the offset the subscriber asked to start after is past the end of the log: the log began again (a
 * server with an in-process bus restarted, a home was restored or reset), so its cursor counts another log's events. The
 * range is in the new log's offsets, every event the new log retains follows, and what the subscriber built from the old
 * one is stale: it reads its state again from the start.
 */
export const BusLagged = Schema.TaggedStruct('Lagged', {
  missedFrom: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  resumeCursor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  restarted: Schema.optionalKey(Schema.Literal(true)),
})
export type BusLagged = typeof BusLagged.Type
