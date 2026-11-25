import { CurrentInvocation, type Invocation, Kernel, type Participant, withInvocation } from '@maocode/kernel'
import { runsGet, runsList, runsSignal, runsStart } from '@maocode/runs'
import { messagesSend } from '@maocode/threads/contracts'
import { Clock, Effect, Option, Schema, type Scope } from 'effect'
import { type Fire, type SourceEvent, type StepAction, type Trigger, type TriggerAction, triggersAdmit, wakeThreadOf } from './contracts.ts'
import type { Store } from './store.ts'
import { type Json, Template } from './template.ts'

/** How many trigger hops one outside event may cause (a trigger whose action feeds another trigger's source). */
export const defaultMaxDepth = 3

type FireMode = 'live' | 'test' | 'dryRun'

/** The automation participant a trigger acts as: its own identity, on behalf of whoever created it. */
const triggerParticipant = (trigger: Trigger): Participant => ({
  id: `trigger:${trigger.id}`,
  kind: 'automation',
  onBehalfOf: trigger.creator ?? { id: trigger.createdBy, kind: trigger.createdBy.startsWith('agent:') ? 'agent' : 'human' },
})

const TurnInput = Schema.Struct({ agent: Schema.optionalKey(Schema.String), model: Schema.optionalKey(Schema.String) })
const decodeTurnInput = Schema.decodeUnknownOption(TurnInput)
const AgentRunOutput = Schema.Struct({ runId: Schema.String, started: Schema.Boolean, state: Schema.String })
const decodeAgentRun = Schema.decodeUnknownEffect(AgentRunOutput)
const toJson = Schema.decodeUnknownEffect(Schema.Json)
const PublishedEvent = Schema.Struct({ seq: Schema.Number, at: Schema.Number, source: Schema.String })
const decodePublished = Schema.decodeUnknownOption(PublishedEvent)

const ErrorDetail = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
const decodeErrorDetail = Schema.decodeUnknownOption(ErrorDetail)

/** A tagged error's tag and its human fields (message, reason, hint), so the history says what to do next. */
const describe = (error: unknown): string =>
  Option.match(decodeErrorDetail(error), {
    onNone: () => (error instanceof Error ? error.message : String(error)),
    onSome: detail => {
      const text = [detail.message, detail.reason, detail.hint].filter(part => part !== undefined).join(' ')
      return `${detail._tag}${text === '' ? '' : `: ${text}`}`
    },
  })

export interface Pipeline {
  readonly handle: (input: {
    readonly trigger: Trigger
    readonly event: SourceEvent
    readonly mode: FireMode
  }) => Effect.Effect<Option.Option<Fire>, never, Kernel>
}

/**
 * The one path every event takes, whatever its source: filter → loop check → dedup key → rate limit → action, each
 * decision recorded with its reason. A filtered event is not history (a busy thread would flood it); everything else is.
 */
export const makePipeline = (options: {
  readonly store: Store
  readonly publish: (fire: Fire) => Effect.Effect<void>
  readonly disabled: (trigger: Trigger) => Effect.Effect<void>
  readonly scope: Scope.Scope
  readonly maxDepth: number
}): Pipeline => {
  const store = options.store

  const none: typeof TurnInput.Type = {}
  /** The agent and model that last ran on the thread, so a wake resumes the same agent unless the action names one. */
  const lastAgent = (threadId: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const [run] = yield* kernel.invoke(runsList, { kind: 'agent.turn', threadId, limit: 1 })
      if (run === undefined) return none
      const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
      return Option.getOrElse(decodeTurnInput(detail.input), () => none)
    }).pipe(Effect.orElseSucceed(() => none))

  /** One action of a fire that is not `Steps`: the effect that runs for it. */
  const actStep = (trigger: Trigger, action: StepAction, context: Json, produced: (subject: string) => Effect.Effect<void>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      switch (action._tag) {
        case 'Wake': {
          const text = Template.renderText(action.message ?? 'Woken by trigger "{{trigger.name}}": {{event.summary}}', context)
          const message = yield* kernel.invoke(messagesSend, {
            thread: action.threadId,
            parts: [
              { _tag: 'Text', text },
              {
                _tag: 'Extension',
                kind: 'trigger.fire',
                data: {
                  triggerId: trigger.id,
                  trigger: trigger.name,
                  fire: Template.render('{{fire}}', context),
                  event: Template.render('{{event}}', context),
                },
              },
            ],
          })
          yield* produced(`message:${message.id}`)
          const remembered = yield* lastAgent(action.threadId)
          const agent = action.agent ?? remembered.agent
          const model = action.model ?? remembered.model
          const started = yield* kernel
            .invokeEncoded('agent.run', { threadId: action.threadId, ...(agent === undefined ? {} : { agent }), ...(model === undefined ? {} : { model }) })
            .pipe(Effect.flatMap(decodeAgentRun))
          yield* produced(`run:${started.runId}`)
          return { messageId: message.id, runId: started.runId, started: started.started, agent: agent ?? null } satisfies Json
        }
        case 'StartRun': {
          // The run is driven in the background; the fire records its id at once (runs.start is idempotent on it).
          const runId = crypto.randomUUID()
          const input = Template.render(action.input, context)
          const invocation = yield* CurrentInvocation
          yield* produced(`run:${runId}`)
          yield* Effect.forkIn(
            kernel
              .invoke(runsStart, {
                kind: action.kind,
                input,
                runId,
                ...(action.threadId === undefined ? {} : { threadId: Template.renderText(action.threadId, context) }),
              })
              .pipe(
                withInvocation(invocation),
                Effect.catchCause(cause =>
                  Effect.logWarning(`trigger ${trigger.id} started run ${runId}, which failed to drive; inspect it with runs.get`, cause),
                ),
              ),
            options.scope,
          )
          return { runId, kind: action.kind } satisfies Json
        }
        case 'Invoke': {
          const output = yield* kernel.invokeEncoded(action.operation, Template.render(action.input, context))
          const published = decodePublished(output)
          if (Option.isSome(published)) yield* produced(`event:${published.value.at}:${published.value.seq}`)
          return Template.bounded(yield* toJson(output))
        }
        case 'Signal': {
          const data = action.data === undefined ? undefined : Template.render(action.data, context)
          const runId = action.runId === undefined ? undefined : Template.renderText(action.runId, context)
          const result = yield* kernel.invoke(runsSignal, {
            event: Template.renderText(action.event, context),
            ...(runId === undefined ? {} : { runId }),
            ...(data === undefined ? {} : { data }),
          })
          return { delivered: result.delivered.map(entry => ({ runId: entry.runId, recorded: entry.recorded, state: entry.state })) } satisfies Json
        }
      }
    })

  /**
   * One action of a fire. `Steps` runs its steps in order within that fire: each step sees the earlier outputs as
   * `{{steps.<n>.<field>}}` (0-based), and a failing step names itself and what already ran. In-fire and not durable like
   * any fire: a retried fire runs the steps again.
   */
  const act = (
    trigger: Trigger,
    action: TriggerAction,
    context: Json,
    produced: (subject: string) => Effect.Effect<void>,
  ): Effect.Effect<Json, unknown, Kernel> =>
    action._tag !== 'Steps'
      ? actStep(trigger, action, context, produced)
      : Effect.gen(function* () {
          const outputs: Array<Json> = []
          // Steps run in order: each one sees the earlier outputs, so they cannot be batched.
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
          for (const [index, step] of action.steps.entries()) {
            const output = yield* actStep(trigger, step, { ...Template.objectOf(context), steps: outputs }, produced).pipe(
              Effect.catch(error =>
                Effect.fail(
                  `step ${index + 1} (${step._tag}) failed: ${describe(error)}; ${index === 0 ? 'nothing ran before it' : `step ${index} already ran`}`,
                ),
              ),
            )
            outputs.push(output)
          }
          return { steps: outputs } satisfies Json
        })

  const handle: Pipeline['handle'] = input =>
    Effect.gen(function* () {
      const { trigger, event, mode } = input
      if (event.checkpoint === true) return Option.none()
      const at = yield* Clock.currentTimeMillis
      const fireId = crypto.randomUUID()
      const eventJson: Json = { key: event.key, subject: event.subject, summary: event.summary, data: event.data }
      const context: Json = { event: eventJson, trigger: { id: trigger.id, name: trigger.name }, fire: { id: fireId, at } }
      const where = Template.matchesAll(trigger.where, eventJson)
      if (!where.ok && mode === 'live') return Option.none()
      const base = { id: fireId, triggerId: trigger.id, triggerName: trigger.name, at, event: { ...event, data: Template.bounded(event.data) }, result: null }
      const settle = (fire: Fire) => Effect.as(Effect.andThen(store.settle(fire), options.publish(fire)), Option.some(fire))
      const dedupKey = trigger.dedupKey === null ? event.key : Template.renderText(trigger.dedupKey, context) || null

      // Loop protection: an event about something this trigger produced never fires it again, and a chain of triggers
      // feeding each other stops after `maxDepth` hops.
      const origin = event.subject === null ? Option.none() : yield* store.produced(event.subject)
      const depth = Option.match(origin, { onNone: () => 0, onSome: entry => entry.depth + 1 })
      if (Option.isSome(origin) && origin.value.trigger_id === trigger.id)
        return yield* settle({
          ...base,
          outcome: 'loop',
          reason: `${event.subject} came from this trigger's own fire; a trigger never fires on its own output`,
          dedupKey,
          depth,
        })
      if (depth > options.maxDepth)
        return yield* settle({
          ...base,
          outcome: 'loop',
          reason: `${depth} trigger hops (max ${options.maxDepth}); ${event.subject} came from trigger ${Option.getOrThrow(origin).trigger_id}`,
          dedupKey,
          depth,
        })

      const recent = yield* store.firedSince(trigger.id, at - trigger.rateLimit.perSeconds * 1000)
      if (recent >= trigger.rateLimit.max)
        return yield* settle({
          ...base,
          outcome: 'rateLimited',
          reason: `rate limit ${trigger.rateLimit.max} per ${trigger.rateLimit.perSeconds}s reached (${recent} recent fires)`,
          dedupKey,
          depth,
        })

      const why = `${trigger.source.type}: ${event.summary}${where.ok ? '' : ` (test fire; where would skip it: ${where.failed})`}`
      if (mode === 'dryRun') return yield* settle({ ...base, outcome: 'dryRun', reason: `would fire on ${why}`, dedupKey: null, depth })

      const wakeThread = wakeThreadOf(trigger.action)
      const invocation: Invocation = {
        participant: triggerParticipant(trigger),
        scope: wakeThread === null ? {} : { thread: wakeThread },
        correlationId: `trigger:${trigger.id}:${fireId}`,
      }
      // Guards (budgets) refuse a fire before it spends anything; the refusal is history, not a failure.
      const kernel = yield* Kernel
      const admitted = yield* kernel
        .invoke(triggersAdmit, {
          triggerId: trigger.id,
          action: trigger.action._tag,
          ...(wakeThread === null ? {} : { threadId: wakeThread }),
        })
        .pipe(withInvocation(invocation), Effect.result)
      if (admitted._tag === 'Failure' && (admitted.failure._tag === 'OperationDenied' || admitted.failure._tag === 'ApprovalRequired'))
        return yield* settle({ ...base, outcome: 'skipped', reason: `${why}; skipped: ${admitted.failure.reason}`, dedupKey: null, depth })

      const claimed = yield* store.begin({ ...base, outcome: 'firing', reason: why, dedupKey, depth })
      if (!claimed) return yield* settle({ ...base, outcome: 'deduped', reason: `dedup key ${dedupKey} already fired`, dedupKey: null, depth })

      const produced = (subject: string) => Effect.orDie(Effect.asVoid(store.recordProduced({ subject, triggerId: trigger.id, fireId, depth })))
      const outcome = yield* act(trigger, trigger.action, context, produced).pipe(withInvocation(invocation), Effect.result)
      const fire: Fire =
        outcome._tag === 'Success'
          ? { ...base, outcome: 'fired', reason: why, dedupKey, depth, result: outcome.success }
          : { ...base, outcome: 'failed', reason: `${why}; the ${trigger.action._tag} action failed: ${describe(outcome.failure)}`, dedupKey, depth }
      const settled = yield* settle(fire)
      if (fire.outcome === 'fired' && trigger.once && mode === 'live') yield* options.disabled(trigger)
      return settled
    }).pipe(
      Effect.withSpan('trigger fire', { attributes: { triggerId: input.trigger.id, source: input.trigger.source.type } }),
      Effect.catchCause(cause =>
        Effect.as(
          Effect.logWarning(`trigger ${input.trigger.id} could not record a fire; check the database, then triggers.fire it again`, cause),
          Option.none(),
        ),
      ),
    )

  return { handle }
}
