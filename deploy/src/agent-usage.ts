import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { modelsInvoke } from '@notrecode/models'
import { migrate, type Migration } from '@notrecode/storage'
import { type UsageEntry, usageRecord, UsageStoreError } from '@notrecode/runtime-contracts/usage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * The loop's spend and the day's calls, for a Worker deployment.
 *
 * A budget can only total what is recorded, and a usage row lands a tick after the call that spent it, so two turns
 * started in the same breath read the same total. Every model call therefore takes a place of its own before the model is
 * asked, and the day's calls are counted from those places: one row per call, with its own id, taken by one statement
 * that refuses to write the row when the day is full. A place is never given back — a call that failed still cost the
 * provider a request — so a day cannot be spent twice. Usage rows carry the dollars.
 *
 * A call that answered and could not be recorded leaves the dollars at zero while the day goes on, so the recorder's
 * failure is noted: the next call is refused, and the day's limit holds in what it counted.
 *
 * The rows are the ones a budget needs; the full usage plugin stays out of this profile, because it archives to files
 * and reads installation dumps a Worker does not have.
 */

const dayMillis = 86_400_000
const callsBudgetId = 'agent-calls-a-day'

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-agent-usage',
    run: Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      sql =>
        sql`CREATE TABLE agent_usage (
        at INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        participant TEXT NOT NULL,
        thread TEXT,
        run TEXT,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL,
        cost_micros INTEGER NOT NULL
      )`,
    ),
  },
  {
    id: '002-agent-call-places',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          // One row per model call: no key a second call could share, so every call takes a place of its own.
          sql`CREATE TABLE agent_call_places (id INTEGER PRIMARY KEY AUTOINCREMENT, day INTEGER NOT NULL, at INTEGER NOT NULL)`,
          sql`CREATE INDEX agent_call_places_day ON agent_call_places (day)`,
          sql`CREATE INDEX agent_usage_at ON agent_usage (at)`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    id: '003-agent-meter-faults',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE agent_meter_faults (id INTEGER PRIMARY KEY AUTOINCREMENT, day INTEGER NOT NULL, at INTEGER NOT NULL)`,
          sql`CREATE INDEX agent_meter_faults_day ON agent_meter_faults (day)`,
        ],
        { discard: true },
      ),
    ),
  },
]

const CountRow = Schema.Struct({ calls: Schema.Number })
const PlaceRow = Schema.Struct({ id: Schema.Number })
const rows = <S extends Schema.Top>(schema: S) => Schema.decodeUnknownEffect(Schema.Array(schema))

export interface AgentUsageOptions {
  /** Model calls one day may make: every call holds one of them before the model is asked. */
  readonly callsPerDay: number
}

/** The loop's spend, and the places that stop two turns taking the same last call. */
export const agentUsagePlugin = (options: AgentUsageOptions) =>
  definePlugin({
    id: 'agent-usage',
    version: '1.0.0',
    operations: [usageRecord],
    setup: Effect.gen(function* () {
      yield* migrate({ plugin: 'agent-usage', migrations })
      const sql = yield* SqlClient.SqlClient

      /**
       * Takes one of the day's calls in a single statement: it writes a place only while the day has room, and answers the
       * row it wrote. Two turns in the same breath cannot both take the last place.
       */
      const takePlace = Effect.fn('take a call place')(function* () {
        const now = yield* Clock.currentTimeMillis
        const day = Math.floor(now / dayMillis)
        // A call that answered and could not be recorded: the dollars stayed at zero for it, so nothing more is spent.
        // A record that cannot be read says nothing either way, so it refuses rather than let a day be spent uncounted.
        const faults = yield* Effect.flatMap(sql`SELECT COUNT(*) AS calls FROM agent_meter_faults WHERE day = ${day}`, rows(CountRow)).pipe(
          Effect.matchCause({
            onSuccess: found => found[0]?.calls ?? 0,
            onFailure: (): number | undefined => undefined,
          }),
        )
        if (faults === undefined)
          return Verdict.deny(
            `${callsBudgetId}: the record of calls that could not be recorded could not be read, so this call is refused: nobody knows whether today was spent uncounted. Try again; a failure here never spends.`,
          )
        if (faults > 0)
          return Verdict.deny(
            `${callsBudgetId}: a model call answered today and could not be recorded, so this call is refused: nothing is spent uncounted. Repair the store this Worker writes to; no model call runs here before tomorrow.`,
          )
        const taken = yield* Effect.flatMap(
          sql`INSERT INTO agent_call_places (day, at)
            SELECT ${day}, ${now}
            WHERE (SELECT COUNT(*) FROM agent_call_places WHERE day = ${day}) < ${options.callsPerDay}
            RETURNING id`,
          rows(PlaceRow),
        ).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        if (taken === undefined)
          return Verdict.deny(`${callsBudgetId}: the day's calls could not be read, so this call is refused. Try again; a failure here never spends.`)
        if (taken.length > 0) return Verdict.allow
        const spent = yield* Effect.flatMap(sql`SELECT COUNT(*) AS calls FROM agent_call_places WHERE day = ${day}`, rows(CountRow)).pipe(
          Effect.catchCause(() => Effect.succeed([])),
        )

        return Verdict.deny(
          `${callsBudgetId}: ${spent[0]?.calls ?? options.callsPerDay} of ${options.callsPerDay} model calls taken today, so this call is refused. Wait for tomorrow, or raise AGENT_MAX_CALLS.`,
        )
      })

      return [
        contribute(usageRecord).impl({
          name: 'durable-object',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const thread = input.thread ?? invocation.scope.thread
              const at = yield* Clock.currentTimeMillis
              const base: UsageEntry = {
                provider: input.provider,
                model: input.model,
                participant: input.participant ?? invocation.participant.id,
                account: input.account ?? null,
                project: input.project ?? invocation.scope.project ?? null,
                inputTokens: input.inputTokens,
                outputTokens: input.outputTokens,
                cachedTokens: input.cachedTokens,
                cacheWriteTokens: input.cacheWriteTokens ?? 0,
                ...(input.cacheMisses === undefined ? {} : { cacheMisses: input.cacheMisses }),
                reasoningTokens: input.reasoningTokens ?? 0,
                ...(input.modelCalls === undefined || input.modelCalls === 1 ? {} : { modelCalls: input.modelCalls }),
                costMicros: input.costMicros,
                measured: input.measured,
                purpose: input.purpose ?? 'other',
                outcome: input.outcome ?? 'succeeded',
                durationMs: input.durationMs ?? null,
                ttftMs: input.ttftMs ?? null,
                ...(input.outputMs === undefined ? {} : { outputMs: input.outputMs }),
                reason: input.reason ?? null,
                at,
              }
              const entry: UsageEntry = thread === undefined ? { ...base, run: invocation.correlationId } : { ...base, thread, run: invocation.correlationId }
              yield* sql`INSERT INTO agent_usage (
                at, provider, model, participant, thread, run,
                input_tokens, output_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, cost_micros
              ) VALUES (
                ${entry.at}, ${entry.provider}, ${entry.model}, ${entry.participant}, ${thread ?? null}, ${entry.run ?? null},
                ${entry.inputTokens}, ${entry.outputTokens}, ${entry.cachedTokens}, ${entry.cacheWriteTokens},
                ${entry.reasoningTokens}, ${entry.costMicros}
              )`.pipe(Effect.mapError(() => new UsageStoreError({ reason: 'the object could not write the call it was told to record' })))

              return entry
            }),
        }),
        contribute(usageRecord).observe({
          name: 'note-a-call-that-could-not-be-recorded',
          tap: event =>
            event._tag === 'Failed'
              ? Effect.gen(function* () {
                  const now = yield* Clock.currentTimeMillis
                  yield* sql`INSERT INTO agent_meter_faults (day, at) VALUES (${Math.floor(now / dayMillis)}, ${now})`
                  yield* Effect.logWarning('a model call answered and could not be recorded; the day stops here')
                }).pipe(Effect.catchCause(() => Effect.void))
              : Effect.void,
        }),
        contribute(modelsInvoke).admit({
          name: 'take-a-call-place',
          guard: () => takePlace(),
        }),
      ]
    }),
  })
