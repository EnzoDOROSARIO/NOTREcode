import { todosGet } from '@maocode/agent-plan/contracts'
import { contribute, CurrentInvocation, definePlugin, Kernel, minIdPrefix, type Participant, resolveIdPrefix, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import {
  type RunDetail,
  type RunState,
  runsApprove,
  runsCancel,
  runsGet,
  runsPause,
  runsReject,
  runsResume,
  runsSignal,
  runsStart,
  runsWatch,
} from '@maocode/runs'
import { migrate } from '@maocode/storage'
import { threadsGet } from '@maocode/threads/contracts'
import { Clock, Effect, Option, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  operations,
  planRunKind,
  type PlanDefinition,
  type PlanDetail,
  PlanNotFound,
  type PlanRow,
  PlanRunInput,
  PlansRefused,
  type PlanSummary,
  plansApprove,
  plansCancel,
  plansExtend,
  plansGet,
  plansList,
  plansPause,
  plansReject,
  plansResume,
  plansStart,
  plansWatch,
  PlanKeys,
} from './contracts.ts'
import { planExposures } from './exposures.ts'
import { planFromTodos } from './from-todos.ts'
import { PlanRules } from './rules.ts'
import type { PlanRunInput as PlanRunInputShape } from './contracts.ts'
import { planRun } from './run-kind.ts'
import { makeStore, migrations } from './store.ts'

/** The person a plan works for: a person calling, or the one an agent or automation acts for. */
const ownerOf = (participant: Participant): string => (participant.kind === 'human' ? participant.id : (participant.onBehalfOf?.id ?? participant.id))

/** A plan's steps run while its run is in one of these: a second plan on the thread would fight it for its turns. */
const openStates: ReadonlyArray<RunState> = ['queued', 'running', 'waitingApproval', 'waiting', 'paused']

/**
 * Nobody has worked a step yet in this revision: a plan journals one activity per step and starts no agent round, so a
 * step's only participant is the plan's owner, who is an approver on purpose. The step runner names the participants its
 * rounds ran as here, so the person who did a step's work is never one of its approvers.
 */
const noWorkers: ReadonlyArray<string> = []

/** `runs.start` takes JSON: the plan is decoded into a JSON document once, and read back from the run's input later. */
const toJson = Schema.decodeUnknownEffect(Schema.Json)
const decodeRunInput = Schema.decodeUnknownEffect(PlanRunInput)

/**
 * Plans (`plans.*`): an ordered list of steps, each an instruction plus a win condition, run as one durable
 * `plan.run`. The run is the state machine and its journal the evidence; this plugin's row only says which run is a
 * thread's plan. Setup needs the `SqlClient` and uses runs (start, pause, resume, cancel, signal, approve, reject,
 * watch), threads and the agent plan's todos. The step engine itself is `run-kind.ts`.
 */
export const plansPlugin = () =>
  definePlugin({
    id: 'plans',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'plans', migrations })
      const store = makeStore(sql)

      const refused = (message: string, hint: string) => new PlansRefused({ message, hint })

      /** The plan a run actually executes, from its journaled input: never a row that could have drifted. */
      const definitionOf = (run: RunDetail) =>
        decodeRunInput(run.input).pipe(
          Effect.map(decoded => decoded.definition),
          Effect.mapError(() =>
            refused(
              `run ${run.runId} holds a plan this plugin cannot read`,
              'The plan definition is journaled as the run input; a run started by something else is not a plan. Start a new plan with plans.start.',
            ),
          ),
        )

      const summaryOf = (row: PlanRow, run: RunDetail, definition: PlanDefinition): PlanSummary => {
        const steps = PlanRules.stepViews({ definition, activities: run.activities, state: run.state })
        const current = steps.find(step => step.state === 'running' || step.state === 'waiting')
        return {
          id: row.id,
          threadId: row.threadId,
          title: row.title,
          runId: row.runId,
          owner: row.owner,
          createdBy: row.createdBy,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          state: run.state,
          currentStep: current?.key ?? null,
          steps: steps.length,
        }
      }

      /** The plan, its run and its steps projected from the journal; a pruned run is a refusal that names the loss. */
      const describe = (row: PlanRow) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel
            .invoke(runsGet, { runId: row.runId })
            .pipe(
              Effect.catchTag('RunNotFound', () =>
                Effect.fail(
                  refused(
                    `plan ${row.id} names run ${row.runId}, which is gone`,
                    'A plan run is its evidence: keep retention off plan.run, then start a new plan.',
                  ),
                ),
              ),
            )
          const definition = yield* definitionOf(run)
          return {
            summary: summaryOf(row, run, definition),
            detail: {
              plan: row,
              run,
              definition,
              steps: PlanRules.stepViews({ definition, activities: run.activities, state: run.state }),
            } satisfies PlanDetail,
          }
        })

      const resolve = (target: { readonly id?: string | undefined; readonly threadId?: string | undefined }) =>
        Effect.gen(function* () {
          if (target.id !== undefined) {
            const resolution = yield* resolveIdPrefix({ raw: target.id, candidates: store.matching })
            if (resolution._tag === 'TooShort')
              return yield* PlanRules.planIdInvalid({ id: resolution.prefix, reason: 'too-short', matches: [], minPrefix: minIdPrefix })
            if (resolution._tag === 'Ambiguous')
              return yield* PlanRules.planIdInvalid({ id: resolution.prefix, reason: 'ambiguous', matches: resolution.candidates, minPrefix: minIdPrefix })
            if (resolution._tag === 'None')
              return yield* new PlanNotFound({ message: `no plan ${resolution.prefix}`, hint: 'List plans with plans.list (mao plans list).' })
            const found = yield* store.byId(resolution.id)
            if (Option.isNone(found))
              return yield* new PlanNotFound({ message: `no plan ${resolution.id}`, hint: 'List plans with plans.list (mao plans list).' })
            return found.value
          }
          const invocation = yield* CurrentInvocation
          const threadId = target.threadId ?? invocation.scope.thread
          if (threadId === undefined)
            return yield* new PlanNotFound({
              message: 'no plan named',
              hint: 'Pass id or threadId, or call it from an agent turn of the plan’s thread.',
            })
          const found = yield* store.latest(threadId)
          if (Option.isNone(found))
            return yield* new PlanNotFound({ message: `thread ${threadId} has no plan`, hint: 'Start one with plans.start (mao plans start).' })
          return found.value
        })

      /** One open plan per thread, like a goal. A pruned or missing run counts as settled: it cannot be fought with. */
      const openPlanOf = (threadId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const found = yield* store.latest(threadId)
          if (Option.isNone(found)) return Option.none<{ readonly row: PlanRow; readonly state: RunState }>()
          const run = yield* Effect.option(kernel.invoke(runsGet, { runId: found.value.runId }))
          if (Option.isNone(run)) return Option.none<{ readonly row: PlanRow; readonly state: RunState }>()
          return Option.some({ row: found.value, state: run.value.state })
        })

      /** `stepsFrom: 'todos'`: the promotion path, so a list the agent already wrote can become a commitment. */
      const fromTodos = (threadId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel
            .invoke(threadsGet, { thread: threadId })
            .pipe(Effect.mapError(() => refused(`thread ${threadId} cannot take a plan`, 'Check the thread id with mao threads list.')))
          const plan = yield* kernel
            .invoke(todosGet, { threadId })
            .pipe(
              Effect.mapError(error =>
                refused(
                  `the thread’s todos cannot be read: ${error._tag}`,
                  'Enable the agent-plan plugin (todos.get), or pass `plan` with the steps you want.',
                ),
              ),
            )
          const definition = PlanRules.stepsFromTodos({ title: `From todos: ${thread.title}`, steps: plan.steps })
          if (definition === undefined)
            return yield* refused(
              `thread ${threadId} has no open todo to promote`,
              'Write the steps with todos.write first, or pass `plan` with the steps you want.',
            )
          return definition
        })

      /** Checked before anything spends: a gate without a reason, a repeated key, a step that does and waits for nothing. */
      const validated = (definition: PlanDefinition) => {
        const gate = PlanRules.refusalOf(definition)
        return gate === null ? Effect.succeed(definition) : Effect.fail(gate)
      }

      const start = (input: typeof plansStart.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const threadId = input.threadId ?? invocation.scope.thread
          if (threadId === undefined) return yield* refused('plans.start needs a thread', 'Pass threadId, or call it from an agent turn.')
          if (input.stepsFrom === 'todos' && input.plan !== undefined)
            return yield* refused('plans.start takes `plan` or `stepsFrom`, not both', 'Pass the plan you drafted, or promote the todos, never both.')
          if (input.stepsFrom === undefined && input.plan === undefined)
            return yield* refused('plans.start needs a plan', 'Pass `plan`, or `stepsFrom: "todos"` to promote the thread’s open todos.')
          const open = yield* openPlanOf(threadId)
          if (Option.isSome(open) && openStates.includes(open.value.state))
            return yield* refused(
              `thread ${threadId} already runs plan ${open.value.row.id} (${open.value.state})`,
              'Finish, cancel or resume that plan first: one open plan per thread, or a second one fights it for the thread’s turns (mao plans show).',
            )
          const draft = input.stepsFrom === 'todos' ? yield* fromTodos(threadId) : input.plan
          if (draft === undefined) return yield* refused('plans.start needs a plan', 'Pass `plan`, or `stepsFrom: "todos"` to promote the todos.')
          const definition = yield* validated(draft)
          const at = yield* Clock.currentTimeMillis
          const id = crypto.randomUUID()
          const runId = crypto.randomUUID()
          const runInput = yield* toJson({ planId: id, threadId, definition, runId } satisfies PlanRunInputShape).pipe(
            Effect.mapError(() =>
              refused(
                `the plan cannot be journaled: ${definition.title}`,
                'A plan is stored as the run input, so every step must serialize: use only the fields of the plan and step schemas.',
              ),
            ),
          )
          yield* kernel.invoke(runsStart, { kind: planRunKind, input: runInput, threadId, runId })
          const row: PlanRow = {
            id,
            threadId,
            title: definition.title,
            runId,
            owner: ownerOf(invocation.participant),
            createdBy: invocation.participant.id,
            createdAt: at,
            updatedAt: at,
          }
          yield* store.insert(row)
          return (yield* describe(row)).summary
        }).pipe(Effect.withSpan('plans start'))

      /**
       * The plan, and `plan: null` for a thread that has none. An id is resolved for real, so a prefix too short to name
       * a plan stays `PlanIdInvalid` and never reads as "this thread has no plan".
       */
      const detail = (input: typeof plansGet.input.Type) =>
        Effect.gen(function* () {
          if (input.id !== undefined) {
            const row = yield* resolve(input)
            return { plan: (yield* describe(row)).detail }
          }
          const found = yield* resolve({ threadId: input.threadId }).pipe(
            Effect.map(row => Option.some(row)),
            Effect.catchTag('PlanNotFound', () => Effect.succeed(Option.none<PlanRow>())),
          )
          if (Option.isNone(found)) return { plan: null }
          return { plan: (yield* describe(found.value)).detail }
        })

      const list = (input: typeof plansList.input.Type) =>
        Effect.gen(function* () {
          const rows = yield* store.list({ threadId: input.threadId, limit: input.limit ?? 20 })
          // One at a time: each row reads its run, and a thread lists at most a handful.
          const described = yield* Effect.forEach(rows, row => Effect.option(describe(row)), { concurrency: 1 })
          return described.flatMap(found => (Option.isSome(found) ? [found.value.summary] : []))
        })

      const paused = (input: { readonly id?: string | undefined; readonly threadId?: string | undefined }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const row = yield* resolve(input)
          yield* kernel.invoke(runsPause, { runId: row.runId })
          return (yield* describe(row)).summary
        })

      const resumed = (input: { readonly id?: string | undefined; readonly threadId?: string | undefined }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          if (invocation.participant.kind !== 'human')
            return yield* refused(
              `only a person may resume a plan (${invocation.participant.id} is ${invocation.participant.kind})`,
              'Tell the user why the plan stopped and ask them to resume it (mao plans resume).',
            )
          const row = yield* resolve(input)
          yield* kernel.invoke(runsResume, { runId: row.runId })
          return (yield* describe(row)).summary
        })

      const cancelled = (input: { readonly id?: string | undefined; readonly threadId?: string | undefined; readonly reason?: string | undefined }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const row = yield* resolve(input)
          yield* kernel.invoke(runsCancel, { runId: row.runId, reason: input.reason ?? `cancelled by ${invocation.participant.id}` })
          return (yield* describe(row)).summary
        })

      /** Rounds are added through the journal (`plan.extend`), so the waiting step takes whatever it was given on replay. */
      const extended = (input: typeof plansExtend.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const row = yield* resolve(input)
          const run = yield* kernel.invoke(runsGet, { runId: row.runId })
          if (run.state !== 'waiting' || run.pendingWait?.event !== 'plan.extend')
            return yield* refused(
              `plan ${row.id} is ${run.state}, not out of rounds`,
              'Extend only a step parked at its round cap. A plan waiting on a person or an event is not re-polled with more rounds.',
            )
          yield* kernel.invoke(runsSignal, {
            event: 'plan.extend',
            runId: row.runId,
            data: { rounds: input.rounds, justification: input.justification, by: invocation.participant.id },
          })
          return (yield* describe(row)).summary
        })

      /** The gate a plan waits on: which step, and is the caller one of its approvers (and not the step's worker). */
      const gateOf = (row: PlanRow) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const run = yield* kernel.invoke(runsGet, { runId: row.runId })
          if (run.pendingApproval === null)
            return yield* refused(
              `plan ${row.id} is ${run.state} and waits on no person`,
              'Read it with plans.get (mao plans show): only a step parked on its Approval condition can be approved or rejected.',
            )
          const approval = run.pendingApproval.key
          const stepKey = PlanKeys.stepOfApprovalKey(approval)
          const definition = yield* definitionOf(run)
          const step = stepKey === null ? undefined : definition.steps.find(candidate => candidate.key === stepKey)
          if (step === undefined)
            return yield* refused(
              `the approval ${approval} names no step of plan ${row.id}`,
              'That run parked on a wait this plugin does not own; read it with runs.get and answer it with runs.approve.',
            )
          const gate = PlanRules.mayApprove({
            participant: invocation.participant,
            owner: row.owner,
            approvers: PlanRules.approversOf({ owner: row.owner, step }),
            // A step's workers are the participants its agent rounds ran as. This revision journals one activity per
            // step and starts no round, so no participant has worked the step yet; the step runner names them here.
            workers: noWorkers,
          })
          if (gate !== null) return yield* gate
          return { approval }
        })

      const approved = (input: { readonly id?: string | undefined; readonly threadId?: string | undefined }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const row = yield* resolve(input)
          const gate = yield* gateOf(row)
          yield* kernel.invoke(runsApprove, { runId: row.runId, approval: gate.approval })
          return (yield* describe(row)).summary
        })

      const rejected = (input: { readonly id?: string | undefined; readonly threadId?: string | undefined; readonly reason?: string | undefined }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const row = yield* resolve(input)
          const gate = yield* gateOf(row)
          yield* kernel.invoke(
            runsReject,
            input.reason === undefined ? { runId: row.runId, approval: gate.approval } : { runId: row.runId, approval: gate.approval, reason: input.reason },
          )
          return (yield* describe(row)).summary
        })

      const watch = (input: typeof plansWatch.input.Type) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const found = yield* store.latest(input.threadId)
            if (Option.isNone(found))
              return yield* Effect.fail(
                new PlanNotFound({ message: `thread ${input.threadId} has no plan`, hint: 'Start one with plans.start (mao plans start).' }),
              )
            const row = found.value
            return kernel.stream(runsWatch, { runId: row.runId }).pipe(Stream.map(event => ({ planId: row.id, runId: row.runId, event })))
          }),
        )

      return [
        contribute(plansStart).impl({ name: 'runs', strength: 'default', run: start }),
        planFromTodos(),
        contribute(plansGet).impl({ name: 'runs', strength: 'default', run: detail }),
        contribute(plansList).impl({ name: 'runs', strength: 'default', run: list }),
        contribute(plansPause).impl({ name: 'runs', strength: 'default', run: paused }),
        contribute(plansResume).impl({ name: 'runs', strength: 'default', run: resumed }),
        contribute(plansCancel).impl({ name: 'runs', strength: 'default', run: cancelled }),
        contribute(plansExtend).impl({ name: 'runs', strength: 'default', run: extended }),
        contribute(plansApprove).impl({ name: 'runs', strength: 'default', run: approved }),
        contribute(plansReject).impl({ name: 'runs', strength: 'default', run: rejected }),
        contribute(plansWatch).impl({ name: 'runs', strength: 'default', run: watch }),
        ...planRun(),
        ...[exposeTools({ name: 'plans', entries: planExposures })].map(whenLoaded),
      ]
    }),
  })
