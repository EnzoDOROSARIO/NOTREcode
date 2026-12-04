import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { PendingApproval, RunEvent, runsApprove, runsReject, runsRetry, runsWatch } from '@maocode/runs/contracts'
import { Effect, Layer, Schema, Stream } from 'effect'
import { explainError } from '../../errors.ts'
import { scopedId } from '../../id-scope.ts'
import { KernelClient } from '../../kernel-client.ts'
import { makeKeptStreams } from '../../kept-streams.ts'
import type { RunControlEvents } from '../../views/run-control-component.ts'
import { runControlChannels } from '../../views/run-control-facts.ts'

/** Loaded with the first panel that draws it, as the islands were: the page's entry carries none of them. */
const RunControl = Component.lazy('RunControl', () => import('../../views/run-control-component.ts').then(module => module.RunControl))

/**
 * The run control as a part of the Effect UI shell (`plans/work/effect-ui-phase4.md` §6): the run's state and the
 * approval it waits on, from `runs.watch`, and the answer the card reports. The page's commands and the ui-control
 * snapshot read this Model, so it stays in the shell's composed Model; the card itself is `run-control-component.ts`.
 */
export const RunControlModel = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  reason: Schema.String,
  pendingApproval: Schema.NullOr(PendingApproval),
  /** An answer is on its way: both buttons wait for it. */
  answering: Schema.Boolean,
  /** What a failed answer said, in the page's words (`explainError`). */
  error: Schema.String,
  /** The wire tag behind `error`, drawn as `data-error-tag`; empty when nothing failed. */
  errorTag: Schema.String,
})
export type RunControlModel = typeof RunControlModel.Type

export const RunControlMessage = UiSchema.TaggedEnum({
  ReceivedRunEvent: { event: RunEvent },
  Approve: {},
  Reject: {},
  /** Retry on the failed run's line, or `page.run.retry`: `runs.retry` runs the turn again from its journal. */
  Retry: {},
  Answered: { state: Schema.String },
  /** `runs.retry` answered: the run is live again, so the failure line goes and the thread works. */
  Retried: { runId: Schema.String, state: Schema.String },
  Failed: { message: Schema.String, tag: Schema.String },
})
export type RunControlMessage = typeof RunControlMessage.Type

/** The card draws the words and carries the wire tag as data (`errors.ts`): the tag is not part of the sentence. */
const failed = (error: unknown): RunControlMessage => {
  const said = explainError(error)
  return RunControlMessage.Failed({ message: said.text, tag: said.tag })
}

class AnswerApproval extends Command.Service<AnswerApproval>()('AnswerApproval', {
  args: { runId: Schema.String, approval: Schema.String, approve: Schema.Boolean },
  success: RunControlMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId, approval, approve }) =>
        (approve ? client.invoke(runsApprove, { runId, approval }) : client.invoke(runsReject, { runId, approval, reason: 'rejected in the web UI' })).pipe(
          Effect.map(result => RunControlMessage.Answered({ state: result.run.state })),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** Committed steps are kept: only the step that failed runs again, so a retry repeats no tool call. */
class RetryRun extends Command.Service<RetryRun>()('RetryRun', { args: { runId: Schema.String }, success: RunControlMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }) =>
        client.invoke(runsRetry, { runId }).pipe(
          Effect.map(run => RunControlMessage.Retried({ runId, state: run.state })),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

interface RunControlStep {
  readonly model: RunControlModel
  readonly commands: ReadonlyArray<Command.Command<RunControlMessage, AnswerApproval | RetryRun>>
}

const init = (runId: string): RunControlModel => ({
  runId,
  state: '',
  reason: '',
  pendingApproval: null,
  answering: false,
  error: '',
  errorTag: '',
})

const answer = (model: RunControlModel, approve: boolean): RunControlStep =>
  model.pendingApproval === null || model.answering
    ? { model, commands: [] }
    : { model: { ...model, answering: true }, commands: [AnswerApproval.make({ runId: model.runId, approval: model.pendingApproval.key, approve })] }

const update = (model: RunControlModel, message: RunControlMessage): RunControlStep => {
  switch (message._tag) {
    case 'ReceivedRunEvent':
      return message.event.event._tag === 'Lifecycle'
        ? {
            model: {
              ...model,
              state: message.event.event.state,
              reason: message.event.event.reason ?? '',
              pendingApproval: message.event.event.pendingApproval,
            },
            commands: [],
          }
        : { model, commands: [] }
    case 'Approve':
      return answer(model, true)
    case 'Reject':
      return answer(model, false)
    case 'Retry':
      return model.state !== 'failed' || model.answering || model.runId === ''
        ? { model, commands: [] }
        : { model: { ...model, answering: true, error: '', errorTag: '' }, commands: [RetryRun.make({ runId: model.runId })] }
    case 'Answered':
      return { model: { ...model, state: message.state, pendingApproval: null, answering: false, error: '', errorTag: '' }, commands: [] }
    case 'Retried':
      return { model: { ...model, state: message.state, reason: '', answering: false, error: '', errorTag: '' }, commands: [] }
    case 'Failed':
      return { model: { ...model, answering: false, error: message.message, errorTag: message.tag }, commands: [] }
  }
}

/** This tab's stream outlives the shell's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<RunControlMessage>({ grace: '5 seconds' })

const watchRun = (runId: string): Stream.Stream<RunControlMessage, never, KernelClient> =>
  liveStreams.stream(
    `run:${runId}`,
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { runId })))).pipe(
      Stream.map(event => RunControlMessage.ReceivedRunEvent({ event })),
      Stream.catch(error => Stream.make(failed(error))),
    ),
  )

/** `prefix` keeps two panels' keys apart in one shell instance (a key may appear once per instance). */
const subscriptions = <M>(
  model: RunControlModel,
  wrap: (message: RunControlMessage) => M,
  prefix = '',
): ReadonlyArray<Subscription.Subscription<M, KernelClient>> =>
  model.runId === '' ? [] : [Subscription.make(`${prefix}runs`, model.runId, runId => watchRun(runId).pipe(Stream.map(wrap)))]

interface RunControlInputs<M> {
  /** The call the run is parked on, read from the thread view; absent until its event arrives. */
  readonly call: { readonly tool: string; readonly summary: string } | null
  /** The layout's panel id: the card's facts travel on this tab's own channel. */
  readonly panel: string
  readonly wrap: (message: RunControlMessage) => M
}

const answerOf = (event: typeof RunControlEvents.Type): RunControlMessage => {
  switch (event._tag) {
    case 'Approve':
      return RunControlMessage.Approve()
    case 'Reject':
      return RunControlMessage.Reject()
    case 'Retry':
      return RunControlMessage.Retry()
  }
}

/** The card's host: this draw's run, published on the tab's channel the card reads (`run-control-facts.ts`). */
const view = <M>(h: Html.H<M>, model: RunControlModel, inputs: RunControlInputs<M>) => {
  runControlChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    state: model.state,
    reason: model.reason,
    pendingApproval: model.pendingApproval,
    call: inputs.call,
    answering: model.answering,
    error: model.error,
  })
  return h.div
    .key(`run-control:${inputs.panel}`)
    .attr('data-run-control-island', '')
    .attr('data-error-tag', model.errorTag)
    .children(
      RunControl(h, {
        key: `run-control:${inputs.panel}`,
        props: { panel: inputs.panel },
        onEmit: event => inputs.wrap(answerOf(event)),
      }),
    )
}

/** The run control part: what the shell root calls for each thread panel. */
export class RunControlPart {
  /** What the run control's Command needs: the page's connection. */
  static readonly layer = Layer.merge(AnswerApproval.layer, RetryRun.layer)
  static readonly init = init
  static readonly update = update
  static readonly subscriptions = subscriptions
  static readonly view = view
}
