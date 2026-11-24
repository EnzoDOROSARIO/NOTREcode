import { Kernel } from '@maocode/kernel'
import { type RunState, runsGet, runsList, runsWatch } from '@maocode/runs'
import { type SourceEvent, SourceFailed, triggerSource } from '@maocode/triggers'
import { Effect, Option, Schema, Stream } from 'effect'
import type { Store } from './store.ts'

const terminal: ReadonlyArray<RunState> = ['completed', 'failed', 'cancelled']

const TurnsConfig = Schema.Struct({ goalId: Schema.NonEmptyString, threadId: Schema.NonEmptyString })

const CursorShape = Schema.Struct({ after: Schema.Number })
const decodeCursor = Schema.decodeUnknownOption(CursorShape)

const failed = (error: { readonly _tag: string }) =>
  new SourceFailed({
    type: 'goal.turns',
    message: error._tag,
    hint: 'The goal source reads runs.watch, runs.get and runs.list; check that the runs plugin is loaded.',
  })

const turnEnded = (run: { readonly runId: string; readonly state: string }): SourceEvent => ({
  key: `run:${run.runId}:${run.state}`,
  subject: `run:${run.runId}`,
  summary: `turn ${run.runId} ${run.state}`,
  data: { runId: run.runId, state: run.state },
})

/**
 * `goal.turns`: every agent turn of the goal's thread that ended. Unlike the generic `run` source, which starts "from
 * now" the first time it runs, it first looks at the thread's newest turn: a turn that ended while no supervisor ran
 * (a one-shot `mao goals create`, a restart) still continues the goal. The fire's dedup key (`run:<id>:<state>`) and
 * `goals.continue`'s own bookkeeping make a turn count once.
 */
export const goalTurnsSource = (store: Store) =>
  triggerSource({
    type: 'goal.turns',
    description: 'Internal to the goals plugin: the agent turns of a goal’s thread that ended (completed, failed, cancelled), from where the goal stands.',
    config: TurnsConfig,
    describe: config => ({ summary: `turns of thread ${config.threadId} end (goal ${config.goalId})` }),
    events: (config, context) => {
      const catchUp = Stream.unwrap(
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const stored = yield* store.byId(config.goalId).pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(stored) || stored.value.goal.phase !== 'active') return Stream.empty
          const [latest] = yield* kernel.invoke(runsList, { kind: 'agent.turn', threadId: config.threadId, limit: 1 })
          const missed =
            latest !== undefined &&
            terminal.includes(latest.state) &&
            latest.runId !== stored.value.lastRunId &&
            latest.updatedAt >= stored.value.goal.createdAt
          return missed ? Stream.make(turnEnded(latest)) : Stream.empty
        }),
      )
      const start = Option.getOrUndefined(decodeCursor(context.cursor))
      const live = Stream.unwrap(Effect.map(Effect.service(Kernel), kernel => kernel.stream(runsWatch, start === undefined ? { fromNow: true } : start))).pipe(
        Stream.mapEffect(event =>
          Effect.gen(function* () {
            const cursor = { after: event.cursor }
            if (event.event._tag !== 'Lifecycle' || !terminal.includes(event.event.state))
              return { key: null, subject: null, summary: '', data: null, cursor, checkpoint: true } satisfies SourceEvent
            const run = yield* (yield* Kernel).invoke(runsGet, { runId: event.runId })
            if (run.kind !== 'agent.turn' || run.threadId !== config.threadId)
              return { key: null, subject: null, summary: '', data: null, cursor, checkpoint: true } satisfies SourceEvent
            return { ...turnEnded({ runId: run.runId, state: event.event.state }), cursor } satisfies SourceEvent
          }),
        ),
      )
      return Stream.merge(catchUp, live).pipe(Stream.mapError(failed))
    },
  })
