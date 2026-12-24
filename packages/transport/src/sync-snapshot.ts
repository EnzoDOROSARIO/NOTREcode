import { Schema } from 'effect'

/**
 * What `inspect` answers, as the sync inspector and `notre sync status` decode it. Apart from `sync-probe.ts`: the page
 * counts from its first frame, and reads this schema only when somebody opens the inspector.
 */

/** One read the page holds, by its canonical key (operation and input with sorted keys), as the sync inspector lists it. */
const SyncKey = Schema.Struct({
  operation: Schema.String,
  input: Schema.Json,
  /** Views reading it now: callers waiting on its query and `stream` consumers sharing its request. */
  subscribers: Schema.Number,
  /** Requests open on the wire for it: fewer than `subscribers` while they share one. */
  streams: Schema.Number,
  /** A shared stream that outlives its last reader (`StreamOptions.linger`). */
  lingering: Schema.Boolean,
  /** Its last answer in memory: `fresh` until a write or `invalidate` names it, then `stale`, drawn while it reads again. */
  answer: Schema.NullOr(Schema.Literals(['fresh', 'stale'])),
  /** The kernel generation its answer was read in, for a catalog (`ConnectOptions.catalogs`). */
  generation: Schema.NullOr(Schema.Number),
  /** Answers and stream elements this page received for it. */
  revision: Schema.Number,
  /** Frame text received for it over the last minute: UTF-16 units, so bytes for ASCII JSON. */
  bytesPerMinute: Schema.Number,
  /** The last write or `invalidate` that dropped its answer, and when (epoch ms, as the probe next saw a frame or an `inspect`). */
  lastInvalidation: Schema.NullOr(Schema.Struct({ at: Schema.Number, by: Schema.String })),
})
export type SyncKey = typeof SyncKey.Type

export const SyncSnapshot = Schema.Struct({
  at: Schema.Number,
  /** The server's current kernel generation id. */
  generation: Schema.NullOr(Schema.Number),
  keys: Schema.Array(SyncKey),
})
export type SyncSnapshot = typeof SyncSnapshot.Type
