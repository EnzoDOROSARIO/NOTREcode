import { Schema } from 'effect'

const Positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/** The `events` section of the installation config. Every field is optional; the defaults are in the README. */
export const EventBusSettings = Schema.Struct({
  /** `in-process`: watchers see this process's changes. `sqlite` (the `mao` CLI's default): every process on this home sees every change. */
  backend: Schema.optionalKey(Schema.Literals(['in-process', 'sqlite'])),
  /** Events each topic keeps for slow subscribers before they get `Lagged` and re-read their store. Default 1024. */
  capacity: Schema.optionalKey(Positive),
  /** `sqlite`: how often another process's events are looked for. Default 100 ms. */
  pollIntervalMs: Schema.optionalKey(Positive),
  /** `sqlite`: how often retention runs. Default 60 000 ms. */
  pruneEveryMs: Schema.optionalKey(Positive),
  /** `sqlite`: the `bus_events` table keeps at most `maxRows` rows (default 10 000), none older than `maxAgeMs` (default one hour). */
  retention: Schema.optionalKey(Schema.Struct({ maxRows: Schema.optionalKey(Positive), maxAgeMs: Schema.optionalKey(Positive) })),
})
export type EventBusSettings = typeof EventBusSettings.Type
