import { accountAnnouncement, accountsList } from '@notrecode/ai-accounts/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { type SourceEvent, SourceFailed } from '@notrecode/triggers/contracts'
import { triggerSource } from '@notrecode/triggers/source'
import { Clock, Effect, Option, Ref, Schema, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { resetStatus } from './contracts.ts'
import { makeReader } from './reader.ts'
import { ResetStatus, Status } from './status.ts'

const source = 'https://codex-resets.com/'
const cursorSchema = Status.fields.data.fields.scheduled_reset
const changes = triggerSource({
  type: 'codex-resets.changed',
  description: 'A Codex reset was announced, moved or passed according to https://codex-resets.com/. Passing the time does not confirm a refill.',
  config: Schema.Struct({}),
  describe: () => ({ summary: 'Codex reset announcements from https://codex-resets.com/' }),
  events: (_, context) => {
    const initial = Option.getOrNull(Schema.decodeUnknownOption(cursorSchema)(context.cursor))
    const start = { previous: initial, first: true }
    return Stream.paginate(start, state =>
      Effect.gen(function* () {
        if (!state.first) yield* Effect.sleep('1 minute')
        const kernel = yield* Kernel
        const result = yield* kernel.invoke(resetStatus, {}).pipe(
          Effect.mapError(
            error =>
              new SourceFailed({
                type: 'codex-resets.changed',
                message: error._tag,
                hint: 'Enable Codex resets and check codex-resets.status.',
              }),
          ),
        )
        const now = yield* Clock.currentTimeMillis
        const scheduled = result.data ? result.data.scheduled_reset : state.previous
        const next = scheduled && Date.parse(scheduled.scheduled_for) > now ? scheduled : null
        const change = ResetStatus.change(state.previous, next, now)
        const reset = next ?? state.previous
        const event: SourceEvent =
          change && reset
            ? {
                key: [reset.id, change, reset.scheduled_for].join('/'),
                subject: reset.id,
                summary: 'Codex reset ' + change + ' · ' + source,
                data: { change, kind: reset.reset_type, scheduledFor: reset.scheduled_for, source },
                cursor: next,
              }
            : { key: null, subject: null, summary: '', data: null, cursor: next, checkpoint: true }

        return [[event], Option.some({ previous: next, first: false })] as const
      }),
    )
  },
})

export const codexResetsPlugin = (pollMinutes: number, windowHours: number) =>
  definePlugin({
    id: 'codex-resets',
    version: '0.1.0',
    operations: [resetStatus],
    setup: Effect.gen(function* () {
      const read = yield* makeReader
      const scope = yield* Effect.scope
      const request = read(pollMinutes).pipe(Effect.provide(FetchHttpClient.layer))
      const latest = yield* Ref.make<Effect.Success<typeof request> | null>(null)
      const refresh = request.pipe(Effect.tap(value => Ref.set(latest, value)))
      const running = yield* Ref.make(false)

      return [
        whenLoaded(
          contribute(accountAnnouncement).finalize({
            name: 'tracker',
            map: () =>
              Effect.gen(function* () {
                const cache = yield* Ref.get(latest)
                const now = yield* Clock.currentTimeMillis
                if ((!cache || cache.retryAt <= now) && !(yield* Ref.getAndSet(running, true)))
                  yield* refresh.pipe(Effect.ensuring(Ref.set(running, false)), Effect.forkIn(scope))
                if (!cache) return null
                const scheduled = cache.last?.data.scheduled_reset
                if (!scheduled || !cache.last) return null
                const at = Date.parse(scheduled.scheduled_for)

                return {
                  kind: scheduled.reset_type,
                  at,
                  startsAt: at - windowHours * 3600000,
                  validUntil: cache.last.checkedAt + 2 * pollMinutes * 60000,
                  missed: cache.missed,
                }
              }),
          }),
        ),
        contribute(resetStatus).impl({
          name: 'tracker',
          run: () =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const cache = yield* refresh
              const now = yield* Clock.currentTimeMillis
              const views = yield* kernel.invoke(accountsList, { kind: 'codex' }).pipe(Effect.option)
              const accounts = Option.isNone(views)
                ? null
                : views.value.map(({ account, quota }) => {
                    const week = quota?.state === 'known' ? quota.windows.find(window => window.kind === 'weekly') : undefined
                    return {
                      id: account.id,
                      weeklyRemainingPercent: week ? 100 - week.usedPercent : null,
                      weeklyResetsAt: week?.resetsAt ?? null,
                      checkedAt: quota?.checkedAt ?? null,
                    }
                  })

              return {
                source,
                checkedAt: cache.last?.checkedAt ?? null,
                ageMs: cache.last ? now - cache.last.checkedAt : null,
                stale: cache.stale,
                missed: cache.missed,
                windowHours,
                data: cache.last?.data ?? null,
                accounts,
              }
            }),
        }),
        whenLoaded(exposeTools({ name: 'codex-resets', entries: [{ _tag: 'Tool', operation: resetStatus.id }] })),
        ...changes.map(whenLoaded),
      ]
    }),
  })
