import type { KernelNotReady, KernelShape } from '@notrecode/kernel/kernel-service'
import type { Migration } from '@notrecode/storage'
import { Cause, Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { SignalKind } from './contracts.ts'
import { Friction, type Thresholds } from './signals.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/*
 * A watched failure wakes the retro thread. Once a recorded key turns recurring (the rule `improve.signals` applies),
 * the plugin asks the triggers plugin to wake `plugins.builtin.self-improve.config.retroThread` with a one-line summary,
 * at most once per key per window. The wake is a `wake.me` invocation, so the message and the agent turn belong to the
 * triggers plugin: nothing here starts a run, edits a file or calls a model.
 *
 * Off by default. With `retroThread` unset a recorded event wakes nothing and costs nothing; when a person sets it, a
 * wake spends that thread's own tokens, which is why only a person can turn it on. `improve.review` is unchanged by a
 * wake, and the wake message names `notre improve signals` (a free query), never a review.
 *
 * Two hits can reach the same key at once (one failure is recorded by the call that failed, another by a call running
 * beside it), so the receipt is a claim taken atomically before the wake, never a row written after it: the insert or
 * the compare-and-swap on the old stamp is what decides which caller wakes the thread. The claim is taken in its own
 * statement, outside any transaction, so no database lock is held across `wake.me`. A definitive refusal (the triggers
 * plugin is not loaded) gives the receipt back only while it is still this claim, so the key stays eligible; an
 * ambiguous outcome (the wake died) leaves the claim in place, because the wake may already have been posted, and the
 * cooldown — the same window — is what bounds a claim nobody completed.
 *
 * No dependency on `@notrecode/triggers`: an installation without the triggers plugin records the signal and skips the
 * wake, and nothing is marked woken until a wake is accepted, so loading the plugin later wakes it.
 */

const windowMs = 86_400_000

export const retroWakeMigrations: ReadonlyArray<Migration> = [
  {
    id: '003-retro-wakes',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE TABLE self_improve_retro_wakes (key TEXT PRIMARY KEY, thread TEXT NOT NULL, at INTEGER NOT NULL)`),
    ),
  },
]

const Counts = Schema.Struct({ kind: SignalKind, hits: Schema.Number, threads: Schema.Number })
const decodeCounts = Schema.decodeUnknownOption(Schema.Array(Counts))
const Slot = Schema.Struct({ thread: Schema.String, at: Schema.Number })
const decodeSlots = Schema.decodeUnknownOption(Schema.Array(Slot))

/** A key never woken is always due; otherwise the window has to have passed since its last wake. */
const due = (input: { readonly at: number | undefined; readonly now: number; readonly windowMs: number }): boolean =>
  input.at === undefined || input.now - input.at >= input.windowMs

/** The one line the retro thread wakes on: what came back, how often, and the free command that reads it. */
const message = (signal: { readonly key: string; readonly hits: number; readonly threads: number }): string =>
  `self-improve: ${signal.key} is recurring (${TextKit.plural({ count: signal.hits, one: 'hit' })} across ${signal.threads} thread${
    signal.threads === 1 ? '' : 's'
  }). Run \`notre improve signals\` to read it, then decide: a rule, a config default or a fix.`

const decodeTagged = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))

const failureTag = (error: unknown): string =>
  Option.getOrElse(
    Option.map(decodeTagged(error), tagged => tagged._tag),
    () => 'Unknown',
  )

export interface RetroWakeOptions {
  /** `KernelHandle.current`: the kernel from a plugin setup, without asking the setup for a `Kernel` service. */
  readonly kernel: Effect.Effect<KernelShape, KernelNotReady>
  readonly sql: SqlClient.SqlClient
  readonly tablesReady: Effect.Effect<void, unknown>
  /** The thread the setting names: `plugins.builtin.self-improve.config.retroThread`. */
  readonly threadId: string
  readonly thresholds: Thresholds
  readonly windowMs?: number | undefined
}

/**
 * The recurring-transition detector and the wake it sends. `onRecorded` runs for every recorded event (only when the
 * setting names a thread), reads that key's own counts back, takes the key's claim when it is recurring and due, and
 * wakes the thread while it holds that claim. It never fails the call it observed: a broken wake is a logged warning.
 */
export const makeRetroWake = (options: RetroWakeOptions) => {
  const sql = options.sql
  const window = options.windowMs ?? windowMs

  /** The receipt this key holds now, if any: the accepted wake (`thread`, `at`) or a claim still in flight. */
  const receiptOf = (key: string): Effect.Effect<Option.Option<typeof Slot.Type>, SqlError> =>
    Effect.map(sql`SELECT thread, at FROM self_improve_retro_wakes WHERE key = ${key}`, rows =>
      Option.fromUndefinedOr(Option.getOrElse(decodeSlots(rows), () => [])[0]),
    )

  /**
   * Take the key's claim in one statement, so exactly one of two concurrent callers gets a row back: an insert that
   * loses the race inserts nothing, and a compare-and-swap on the previous stamp fails when another caller already
   * moved it. No transaction wraps this, so no lock survives into the wake.
   */
  const claim = (key: string, previous: Option.Option<typeof Slot.Type>, now: number) =>
    Effect.map(
      Option.isSome(previous)
        ? sql`UPDATE self_improve_retro_wakes SET thread = ${options.threadId}, at = ${now}
            WHERE key = ${key} AND at = ${previous.value.at}
            RETURNING at`
        : sql`INSERT OR IGNORE INTO self_improve_retro_wakes (key, thread, at) VALUES (${key}, ${options.threadId}, ${now})
            RETURNING at`,
      rows => rows.length > 0,
    )

  /** Give the receipt back after a definitive refusal — only if the row is still this claim, never another caller's. */
  const release = (key: string, previous: Option.Option<typeof Slot.Type>, now: number) =>
    Effect.asVoid(
      Option.isSome(previous)
        ? sql`UPDATE self_improve_retro_wakes SET thread = ${previous.value.thread}, at = ${previous.value.at}
            WHERE key = ${key} AND thread = ${options.threadId} AND at = ${now}`
        : sql`DELETE FROM self_improve_retro_wakes WHERE key = ${key} AND thread = ${options.threadId} AND at = ${now}`,
    )

  const onRecorded = (key: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* options.tablesReady
      const counts = yield* sql`SELECT kind, COUNT(*) AS hits, COUNT(DISTINCT COALESCE(thread, '')) AS threads
        FROM self_improve_events WHERE key = ${key} GROUP BY kind ORDER BY hits DESC LIMIT 1`
      const signal = Option.getOrElse(decodeCounts(counts), () => [])[0]
      if (signal === undefined || !Friction.isRecurring(signal, options.thresholds)) return false
      const previous = yield* receiptOf(key)
      const lastAt = Option.map(previous, slot => slot.at)
      if (!due({ at: Option.getOrUndefined(lastAt), now, windowMs: window })) return false
      const kernel = yield* Effect.orElseSucceed(options.kernel, () => undefined)
      if (kernel === undefined) return false
      if (!(yield* claim(key, previous, now))) return false
      const woke = yield* Effect.result(
        kernel.invokeEncoded('wake.me', {
          threadId: options.threadId,
          on: 'timer',
          target: '1s',
          message: message({ key, hits: signal.hits, threads: signal.threads }),
          once: true,
        }),
      )
      if (woke._tag === 'Success') return true
      yield* release(key, previous, now)
      yield* Effect.logWarning(
        `self-improve: ${key} is recurring but the retro thread ${options.threadId} was not woken: wake.me failed (${failureTag(
          woke.failure,
        )}). Load the triggers plugin, or unset plugins.builtin.self-improve.config.retroThread.`,
      )

      return false
    }).pipe(
      Effect.catchCause(cause =>
        Effect.as(Effect.logWarning(`self-improve: could not wake the retro thread for ${key}`, { cause: Cause.pretty(cause) }), false),
      ),
    )

  return { onRecorded }
}
