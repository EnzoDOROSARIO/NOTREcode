import { type Migration, migrate } from '@notrecode/storage'
import { Clock, Effect, Ref, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ProviderLimits } from './contracts.ts'

/**
 * What a provider allows, counted before every call (`web.search`): a fixed window from its first request, a spacing
 * between requests, one request at a time, and a pause until a reset. The decision is pure; two backings (memory and
 * the shared SQLite table) write the row it decides. Time comes only from Clock.
 */

export interface LimitRow {
  readonly windowStart: number | null
  readonly used: number
  readonly busyUntil: number | null
  readonly pausedUntil: number | null
  readonly reason: string | null
  readonly version: number
}

export const emptyLimitRow: LimitRow = { windowStart: null, used: 0, busyUntil: null, pausedUntil: null, reason: null, version: 0 }

/** Longer than the 20 s request timeout, so a crashed process's serial slot frees itself. */
export const serialHoldMillis = 25_000
/** A pause is capped at 48 h from now, however far the provider says to wait. */
export const maxPauseMillis = 48 * 60 * 60 * 1_000

export type LimitDecision = { readonly allowed: true; readonly next: LimitRow } | { readonly allowed: false; readonly until: number; readonly reason: string }

const windowReason = (window: { readonly requests: number; readonly seconds: number }) => `limit of ${window.requests} requests per ${window.seconds} s`

/**
 * The limit decisions, pure: what a provider still allows at `now`, the row each call and each pause leaves behind.
 * The stores write those rows; nothing here reads a clock or a table.
 */
export class SearchLimits {
  /** A provider paused or with its window full at `now`; undefined when it can be called now. */
  static readonly pausedNow = (
    row: LimitRow | undefined,
    limits: ProviderLimits | undefined,
    now: number,
  ): { readonly until: number; readonly reason: string } | undefined => {
    if (row === undefined) return undefined
    if (row.pausedUntil !== null && row.pausedUntil > now) return { until: row.pausedUntil, reason: row.reason ?? 'paused by the provider' }
    const window = limits?.window
    if (window !== undefined && row.windowStart !== null) {
      const end = row.windowStart + window.seconds * 1_000
      if (row.used >= window.requests && now < end) return { until: end, reason: windowReason(window) }
    }

    return undefined
  }

  /** Whether a call may start now: the next row to store, or until when and why it is refused. */
  static readonly decideReserve = (row: LimitRow, limits: ProviderLimits | undefined, now: number): LimitDecision => {
    if (row.pausedUntil !== null && row.pausedUntil > now) {
      return { allowed: false, until: row.pausedUntil, reason: row.reason ?? 'paused by the provider' }
    }
    if (row.busyUntil !== null && row.busyUntil > now) {
      return { allowed: false, until: row.busyUntil, reason: limits?.serial === true ? 'another request is still running' : 'spacing between requests' }
    }
    let windowStart = row.windowStart
    let used = row.used
    const window = limits?.window
    if (window !== undefined) {
      const start = windowStart ?? now
      if (windowStart === null || now >= start + window.seconds * 1_000) {
        windowStart = now
        used = 0
      }
      if (used >= window.requests) {
        return { allowed: false, until: (windowStart ?? now) + window.seconds * 1_000, reason: windowReason(window) }
      }
      used += 1
    }
    const busyUntil = limits?.serial === true ? now + serialHoldMillis : now + (limits?.spacingMillis ?? 0)
    const stillPaused = row.pausedUntil !== null && row.pausedUntil > now
    return {
      allowed: true,
      next: {
        windowStart,
        used,
        busyUntil,
        pausedUntil: stillPaused ? row.pausedUntil : null,
        reason: stillPaused ? row.reason : null,
        version: row.version + 1,
      },
    }
  }

  /** The row after a call ends: the next call waits `spacingMillis` after the end of this one. */
  static readonly decideFinish = (row: LimitRow, limits: ProviderLimits | undefined, now: number): LimitRow => {
    if (limits?.serial !== true) return row

    return {
      windowStart: row.windowStart,
      used: row.used,
      busyUntil: now + (limits.spacingMillis ?? 0),
      pausedUntil: row.pausedUntil,
      reason: row.reason,
      version: row.version + 1,
    }
  }

  /** The row after a pause: the later of the existing pause and the new one, capped at 48 h from now. */
  static readonly decidePause = (row: LimitRow, until: number, reason: string, now: number): LimitRow => {
    const capped = Math.min(until, now + maxPauseMillis)
    if (capped <= now) return row
    if (row.pausedUntil !== null && row.pausedUntil >= capped) return row

    return {
      windowStart: row.windowStart,
      used: row.used,
      busyUntil: row.busyUntil,
      pausedUntil: capped,
      reason,
      version: row.version + 1,
    }
  }
}

export interface LimitStore {
  readonly reserve: (provider: string, limits: ProviderLimits | undefined) => Effect.Effect<LimitDecision>
  readonly finish: (provider: string, limits: ProviderLimits | undefined) => Effect.Effect<void>
  /** Returns the effective pause end (epoch ms), capped and never earlier than an existing pause. */
  readonly pause: (provider: string, until: number, reason: string) => Effect.Effect<number>
  readonly read: () => Effect.Effect<ReadonlyMap<string, LimitRow>>
}

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-web-search-limits',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE IF NOT EXISTS web_search_limits (
          provider TEXT PRIMARY KEY,
          window_start INTEGER,
          used INTEGER NOT NULL DEFAULT 0,
          busy_until INTEGER,
          paused_until INTEGER,
          reason TEXT,
          version INTEGER NOT NULL DEFAULT 0
        )`,
      ),
    ),
  },
]

const memoryStore = Effect.gen(function* () {
  const rows = yield* Ref.make(new Map<string, LimitRow>())
  const reserve = (provider: string, limits: ProviderLimits | undefined): Effect.Effect<LimitDecision> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      return yield* Ref.modify(rows, (map): readonly [LimitDecision, Map<string, LimitRow>] => {
        const decision = SearchLimits.decideReserve(map.get(provider) ?? emptyLimitRow, limits, now)
        if (!decision.allowed) return [decision, map]
        return [decision, new Map(map).set(provider, decision.next)]
      })
    })
  const finish = (provider: string, limits: ProviderLimits | undefined) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* Ref.update(rows, map => {
        const row = map.get(provider)
        if (row === undefined) return map
        const next = SearchLimits.decideFinish(row, limits, now)
        return next.version === row.version ? map : new Map(map).set(provider, next)
      })
    })
  const pause = (provider: string, until: number, reason: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const effective = yield* Ref.modify(rows, map => {
        const row = map.get(provider) ?? emptyLimitRow
        const next = SearchLimits.decidePause(row, until, reason, now)
        const end = next.pausedUntil ?? Math.min(until, now + maxPauseMillis)
        return [end, next.version === row.version ? map : new Map(map).set(provider, next)]
      })

      return effective
    })

  return { reserve, finish, pause, read: () => Effect.map(Ref.get(rows), map => new Map(map)) } satisfies LimitStore
})

const StoredFields = Schema.Struct({
  window_start: Schema.NullOr(Schema.Number),
  used: Schema.Number,
  busy_until: Schema.NullOr(Schema.Number),
  paused_until: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
  version: Schema.Number,
})
const StoredRow = Schema.Struct({
  provider: Schema.String,
  window_start: Schema.NullOr(Schema.Number),
  used: Schema.Number,
  busy_until: Schema.NullOr(Schema.Number),
  paused_until: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
  version: Schema.Number,
})
const decodeStoredFields = Schema.decodeUnknownEffect(Schema.Array(StoredFields))
const decodeStoredRows = Schema.decodeUnknownEffect(Schema.Array(StoredRow))

const toRow = (row: typeof StoredFields.Type): LimitRow => ({
  windowStart: row.window_start,
  used: row.used,
  busyUntil: row.busy_until,
  pausedUntil: row.paused_until,
  reason: row.reason,
  version: row.version,
})

const sqlStore = Effect.fn('web-tools search limits store')(function* (sql: SqlClient.SqlClient) {
  const ready = yield* Effect.cached(migrate({ plugin: 'web-tools', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql)))

  const readRow = (provider: string) =>
    Effect.flatMap(sql`SELECT window_start, used, busy_until, paused_until, reason, version FROM web_search_limits WHERE provider = ${provider}`, raw =>
      Effect.map(decodeStoredFields(raw), rows => (rows[0] === undefined ? emptyLimitRow : toRow(rows[0]))),
    )

  const writeRow = (provider: string, previous: LimitRow, next: LimitRow) =>
    previous.version === 0
      ? Effect.map(
          sql`INSERT INTO web_search_limits (provider, window_start, used, busy_until, paused_until, reason, version)
              VALUES (${provider}, ${next.windowStart}, ${next.used}, ${next.busyUntil}, ${next.pausedUntil}, ${next.reason}, ${next.version})
              ON CONFLICT(provider) DO NOTHING RETURNING provider`,
          rows => rows.length > 0,
        )
      : Effect.map(
          sql`UPDATE web_search_limits SET window_start = ${next.windowStart}, used = ${next.used}, busy_until = ${next.busyUntil},
              paused_until = ${next.pausedUntil}, reason = ${next.reason}, version = ${next.version}
              WHERE provider = ${provider} AND version = ${previous.version} RETURNING provider`,
          rows => rows.length > 0,
        )

  /** Re-reads and decides again when another process wrote first, at most ten times. */
  const mutate = (provider: string, decide: (row: LimitRow, now: number) => LimitRow, attempt = 0): Effect.Effect<LimitRow | undefined, unknown> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const row = yield* readRow(provider)
      const next = decide(row, now)
      if (next.version === row.version) return next
      const stored = yield* writeRow(provider, row, next)
      if (stored) return next

      return attempt + 1 < 10 ? yield* mutate(provider, decide, attempt + 1) : undefined
    })

  const reserveOnce = (provider: string, limits: ProviderLimits | undefined, attempt: number): Effect.Effect<LimitDecision, unknown> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const row = yield* readRow(provider)
      const decision = SearchLimits.decideReserve(row, limits, now)
      if (!decision.allowed) return decision
      const stored = yield* writeRow(provider, row, decision.next)
      if (stored) return decision
      if (attempt + 1 < 10) return yield* reserveOnce(provider, limits, attempt + 1)

      return { allowed: false, until: now + 1_000, reason: 'the search limits store stayed busy' } satisfies LimitDecision
    })

  const reserve = (provider: string, limits: ProviderLimits | undefined): Effect.Effect<LimitDecision> =>
    Effect.gen(function* () {
      yield* ready
      return yield* reserveOnce(provider, limits, 0)
    }).pipe(
      Effect.catch((): Effect.Effect<LimitDecision> =>
        Effect.map(Clock.currentTimeMillis, now => ({ allowed: false, until: now + 1_000, reason: 'the search limits store failed' })),
      ),
    )

  const finish = (provider: string, limits: ProviderLimits | undefined): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* ready
      yield* mutate(provider, (row, now) => SearchLimits.decideFinish(row, limits, now))
    }).pipe(
      Effect.asVoid,
      Effect.catch(error => Effect.logWarning(`the web search limits store did not record a finished ${provider} call: ${error}`, error)),
    )

  const pause = (provider: string, until: number, reason: string): Effect.Effect<number> =>
    Effect.gen(function* () {
      yield* ready
      const now = yield* Clock.currentTimeMillis
      const capped = Math.min(until, now + maxPauseMillis)
      const next = yield* mutate(provider, (row, at) => SearchLimits.decidePause(row, until, reason, at))

      return next?.pausedUntil ?? capped
    }).pipe(Effect.catch(() => Effect.succeed(until)))

  const read = (): Effect.Effect<ReadonlyMap<string, LimitRow>> =>
    Effect.gen(function* () {
      yield* ready
      // whole-table-read: one row per provider id, bounded by the providers this installation registers; the providers
      // list and the paused annotation need every row at once.
      const rows = yield* decodeStoredRows(yield* sql`SELECT provider, window_start, used, busy_until, paused_until, reason, version FROM web_search_limits`)

      return new Map(rows.map(row => [row.provider, toRow(row)]))
    }).pipe(Effect.catch(() => Effect.succeed(new Map<string, LimitRow>())))

  return { reserve, finish, pause, read } satisfies LimitStore
})

/** The store over SQLite when the profile has a `SqlClient`, else in memory; its table is migrated at first use. */
export const makeLimitStore = (sql: SqlClient.SqlClient | undefined): Effect.Effect<LimitStore> => (sql === undefined ? memoryStore : sqlStore(sql))
