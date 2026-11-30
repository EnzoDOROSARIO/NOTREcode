import type { KernelNotReady, KernelShape } from '@maocode/kernel'
import type { Migration } from '@maocode/storage'
import { Cause, Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { SignalKind } from './contracts.ts'
import { Friction, type Thresholds } from './signals.ts'

/*
 * A watched failure wakes the retro thread. Once a recorded key turns recurring (the rule `improve.signals` applies),
 * the plugin asks the triggers plugin to wake `plugins.builtin.self-improve.config.retroThread` with a one-line summary,
 * at most once per key per window. The wake is a `wake.me` invocation, so the message and the agent turn belong to the
 * triggers plugin: nothing here starts a run, edits a file or calls a model.
 *
 * Off by default. With `retroThread` unset a recorded event wakes nothing and costs nothing; when a person sets it, a
 * wake spends that thread's own tokens, which is why only a person can turn it on. `improve.review` is unchanged by a
 * wake, and the wake message names `mao improve signals` (a free query), never a review.
 *
 * No dependency on `@maocode/triggers`: an installation without the triggers plugin records the signal and skips the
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
const LastWake = Schema.Struct({ at: Schema.Number })
const decodeLastWake = Schema.decodeUnknownOption(Schema.Array(LastWake))

/** A key never woken is always due; otherwise the window has to have passed since its last wake. */
const due = (input: { readonly at: number | undefined; readonly now: number; readonly windowMs: number }): boolean =>
  input.at === undefined || input.now - input.at >= input.windowMs

/** The one line the retro thread wakes on: what came back, how often, and the free command that reads it. */
const message = (signal: { readonly key: string; readonly hits: number; readonly threads: number }): string =>
  `self-improve: ${signal.key} is recurring (${signal.hits} hit${signal.hits === 1 ? '' : 's'} across ${signal.threads} thread${
    signal.threads === 1 ? '' : 's'
  }). Run \`mao improve signals\` to read it, then decide: a rule, a config default or a fix.`

const failureTag = (error: unknown): string =>
  typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string' ? error._tag : 'Unknown'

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
 * setting names a thread), reads that key's own counts back, and wakes the thread when the key is recurring and the
 * window has passed. It never fails the call it observed: a broken wake is a logged warning.
 */
export const makeRetroWake = (options: RetroWakeOptions) => {
  const sql = options.sql
  const window = options.windowMs ?? windowMs

  const onRecorded = (key: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* options.tablesReady
      const counts = yield* sql`SELECT kind, COUNT(*) AS hits, COUNT(DISTINCT COALESCE(thread, '')) AS threads
        FROM self_improve_events WHERE key = ${key} GROUP BY kind ORDER BY hits DESC LIMIT 1`
      const signal = Option.getOrElse(decodeCounts(counts), () => [])[0]
      if (signal === undefined || !Friction.isRecurring(signal, options.thresholds)) return false
      const wokenAt = yield* sql`SELECT at FROM self_improve_retro_wakes WHERE key = ${key}`
      const last = Option.getOrElse(decodeLastWake(wokenAt), () => [])[0]
      if (!due({ at: last?.at, now, windowMs: window })) return false
      const kernel = yield* Effect.orElseSucceed(options.kernel, () => undefined)
      if (kernel === undefined) return false
      const woke = yield* Effect.result(
        kernel.invokeEncoded('wake.me', {
          threadId: options.threadId,
          on: 'timer',
          target: '1s',
          message: message({ key, hits: signal.hits, threads: signal.threads }),
          once: true,
        }),
      )
      if (woke._tag === 'Failure') {
        yield* Effect.logWarning(
          `self-improve: ${key} is recurring but the retro thread ${options.threadId} was not woken: wake.me failed (${failureTag(
            woke.failure,
          )}). Load the triggers plugin, or unset plugins.builtin.self-improve.config.retroThread.`,
        )
        return false
      }
      yield* sql`INSERT INTO self_improve_retro_wakes (key, thread, at) VALUES (${key}, ${options.threadId}, ${now})
        ON CONFLICT (key) DO UPDATE SET thread = excluded.thread, at = excluded.at`
      return true
    }).pipe(
      Effect.catchCause(cause =>
        Effect.as(Effect.logWarning(`self-improve: could not wake the retro thread for ${key}`, { cause: Cause.pretty(cause) }), false),
      ),
    )

  return { onRecorded }
}
