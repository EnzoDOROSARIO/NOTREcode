import { PendingApproval, RunEvent, runsApprove, runsReject, runsWatch } from '@maocode/runs/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { makeKeptStreams } from '../kept-streams.ts'
import { ButtonStyles } from '../ui/button.ts'
import { Ui } from '../ui/parts.ts'
import { scopedId } from '../id-scope.ts'

const Model = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  reason: Schema.String,
  pendingApproval: Schema.NullOr(PendingApproval),
  /** An answer is on its way: both buttons wait for it. */
  answering: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  ReceivedRunEvent: { event: RunEvent },
  Approve: {},
  Reject: {},
  Answered: { state: Schema.String },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

const Answer = Command.define('AnswerApproval', {
  args: { runId: Schema.String, approval: Schema.String, approve: Schema.Boolean },
  messages: [Message.Answered, Message.Failed],
  execute: ({ runId, approval, approve }: { readonly runId: string; readonly approval: string; readonly approve: boolean }) =>
    KernelClient.use(client =>
      approve ? client.invoke(runsApprove, { runId, approval }) : client.invoke(runsReject, { runId, approval, reason: 'rejected in the web UI' }),
    ).pipe(
      Effect.map(result => Message.Answered({ state: result.run.state })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const answer = (model: Model, approve: boolean) =>
  model.pendingApproval === null || model.answering
    ? { model }
    : { model: { ...model, answering: true }, commands: [Answer({ runId: model.runId, approval: model.pendingApproval.key, approve })] }

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    ReceivedRunEvent: ({ event }) =>
      event.event._tag === 'Lifecycle'
        ? {
            model: {
              ...model,
              state: event.event.state,
              reason: event.event.reason ?? '',
              pendingApproval: event.event.pendingApproval,
            },
          }
        : { model },
    Approve: () => answer(model, true),
    Reject: () => answer(model, false),
    Answered: ({ state }) => ({ model: { ...model, state, pendingApproval: null, answering: false, error: '' } }),
    Failed: ({ message: error }) => ({ model: { ...model, answering: false, error } }),
  })

/** This tab's stream outlives the tab collection's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<Message>({ grace: '5 seconds' })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    runs: entry(
      { runId: Schema.String },
      {
        modelToDependencies: model => ({ runId: model.runId }),
        dependenciesToStream: ({ runId }) =>
          runId === ''
            ? Stream.empty
            : liveStreams.stream(
                `run:${runId}`,
                Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { runId })))).pipe(
                  Stream.map(event => Message.ReceivedRunEvent({ event })),
                  Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
                ),
              ),
      },
    ),
  }))

const ApproveStyle = ButtonStyles.primarySm
const RejectStyle = ButtonStyles.secondarySm

const styles = {
  // A failed run's line is the last thing above the composer: it keeps its own row and its own space under it, so it
  // cannot read as colliding with the composer's plan-mode bar (QA 2026-11-28 item 4).
  runControl: css.class({ marginTop: 1.5, marginBottom: 1.5, _empty: { display: 'none' }, phone: { marginBottom: 2 } }),
  approval: css.class({
    display: 'grid',
    gap: 1,
    paddingBlock: 1.75,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  title: css.class({ margin: 0, fontWeight: 'medium' }),
  args: css.class({
    justifySelf: 'start',
    maxWidth: '100%',
    paddingBlock: 0.25,
    paddingInline: 1,
    borderRadius: 'sm',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
  }),
  reason: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1, marginTop: 0.5 }),
}

interface Inputs {
  /** The call the run is parked on, read from the thread view by the shell; absent until its event arrives. */
  readonly call: { readonly tool: string; readonly summary: string } | null
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  const pending = model.pendingApproval
  const failure =
    model.state === 'failed' && model.reason !== '' ? [h.p([h.Id(scopedId('run-reason')), h.Class(inlineError), h.Role('alert')], [model.reason])] : []
  const error = model.error === '' ? [] : [h.p([h.Id(scopedId('run-error')), h.Class(inlineError), h.Role('alert')], [model.error])]
  if (pending === null) return h.div([h.Id(scopedId('run-control')), h.Class(styles.runControl)], [...failure, ...error])
  return h.div(
    [h.Id(scopedId('run-control')), h.Class(styles.runControl)],
    [
      h.div(
        [h.Id(scopedId('approval')), h.Class(classes(styles.approval, Ui.cardTones.warning)), h.Role('group'), h.AriaLabelledBy(scopedId('approval-title'))],
        [
          h.p(
            [h.Id(scopedId('approval-title')), h.Class(styles.title)],
            inputs.call === null ? ['Allow this tool call?'] : ['Allow ', h.strong([], [inputs.call.tool]), '?'],
          ),
          ...(inputs.call === null || inputs.call.summary === ''
            ? []
            : [h.code([h.Id(scopedId('approval-args')), h.Class(styles.args)], [inputs.call.summary])]),
          h.p([h.Id(scopedId('approval-reason')), h.Class(styles.reason)], [pending.reason]),
          h.div(
            [h.Class(classes(styles.actions, phoneTargets))],
            [
              Button.view(
                { label: 'Reject', style: RejectStyle, busy: model.answering, onClick: Message.Reject(), attributes: { button: [h.Id(scopedId('reject'))] } },
                h,
              ),
              Button.view(
                {
                  label: 'Approve',
                  style: ApproveStyle,
                  busy: model.answering,
                  onClick: Message.Approve(),
                  attributes: { button: [h.Id(scopedId('approve'))] },
                },
                h,
              ),
            ],
          ),
        ],
      ),
      ...error,
    ],
  )
})

/** Run control as a UI contribution: the approval card and the run state, from `runs.watch`. */
export const RunControl = Bundle.make('RunControl', {
  Model,
  Message,
  init: () => ({ model: runControlInitial('') }),
  update,
  subscriptions,
  view,
})

export const runControlInitial = (runId: string): Model => ({ runId, state: '', reason: '', pendingApproval: null, answering: false, error: '' })
export type RunControlModel = Model
