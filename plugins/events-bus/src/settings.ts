import { Schema } from 'effect'

const Positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/** The `events` section of the installation config. Every field is optional; the defaults are in the README. */
export const EventBusSettings = Schema.Struct({
  /** `sqlite` (the runtime default on a file home): every process on this home sees every change. `in-process`: this process's only. */
  backend: Schema.optionalKey(Schema.Literals(['in-process', 'sqlite'])),
  /** Events each topic keeps for slow subscribers before they get `Lagged` and re-read their store. Default 1024. */
  capacity: Schema.optionalKey(Positive),
  /** `sqlite`: how another process's events are noticed. `probe` looks for the newest offset and reads only when it moved; `poll` reads the table every `pollIntervalMs`. Default `probe`. */
  notification: Schema.optionalKey(Schema.Literals(['probe', 'poll'])),
  /** `sqlite`: `probe`: how long to wait between two looks for the newest offset while nothing arrives. Default 25 ms. */
  probeIntervalMs: Schema.optionalKey(Positive),
  /** `sqlite`: `probe`: the ceiling the wait backs off to after a long quiet spell. Default 500 ms. */
  probeMaxIntervalMs: Schema.optionalKey(Positive),
  /** `sqlite`: `poll`: how often another process's events are looked for. Default 100 ms. */
  pollIntervalMs: Schema.optionalKey(Positive),
  /** `sqlite`: how often retention runs. Default 60 000 ms. */
  pruneEveryMs: Schema.optionalKey(Positive),
  /** `sqlite`: records one read returns; a longer backlog arrives in further batches, in offset order. Default 256. */
  batchSize: Schema.optionalKey(Positive),
  /** `sqlite`: how long streamed text may wait so that many chunks share one write; every other event is written at once, after what waits. 0 writes each chunk on its own. Default 50 ms. */
  batchMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** `sqlite`: the `bus_events` table keeps at most `maxRows` rows (default 10 000), none older than `maxAgeMs` (default one hour). */
  retention: Schema.optionalKey(Schema.Struct({ maxRows: Schema.optionalKey(Positive), maxAgeMs: Schema.optionalKey(Positive) })),
})
export type EventBusSettings = typeof EventBusSettings.Type
