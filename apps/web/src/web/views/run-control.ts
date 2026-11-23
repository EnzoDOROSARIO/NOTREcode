import { PendingApproval, RunEvent, runsApprove, runsReject, runsWatch } from '@maocode/runs'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  reason: Schema.String,
  pendingApproval: Schema.NullOr(PendingApproval),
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
    Approve: () =>
      model.pendingApproval === null ? { model } : { model, commands: [Answer({ runId: model.runId, approval: model.pendingApproval.key, approve: true })] },
    Reject: () =>
      model.pendingApproval === null ? { model } : { model, commands: [Answer({ runId: model.runId, approval: model.pendingApproval.key, approve: false })] },
    Answered: ({ state }) => ({ model: { ...model, state, pendingApproval: null, error: '' } }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    runs: entry(
      { runId: Schema.String },
      {
        modelToDependencies: model => ({ runId: model.runId }),
        dependenciesToStream: ({ runId }) =>
          runId === ''
            ? Stream.empty
            : Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { runId })))).pipe(
                Stream.map(event => Message.ReceivedRunEvent({ event })),
                Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
              ),
      },
    ),
  }))

const ApproveStyle = Recipes.Button.style({})
const RejectStyle = Recipes.Button.style({})

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('run-control'), h.Class('panel')],
    model.runId === ''
      ? [h.h2([], ['Run']), h.p([h.Id('run-empty')], ['No run yet.'])]
      : [
          h.h2([], ['Run']),
          h.p([h.Id('run-state')], [model.state]),
          model.reason === '' ? h.p([h.Id('run-reason')], []) : h.p([h.Id('run-reason')], [model.reason]),
          model.pendingApproval === null
            ? h.div([h.Id('approval')], [])
            : h.div(
                [h.Id('approval'), h.Class('approval')],
                [
                  h.p([h.Id('approval-reason'), h.Role('alert')], [model.pendingApproval.reason]),
                  Button.view({ label: 'Approve', style: ApproveStyle, attributes: { button: [h.Id('approve')] }, onClick: Message.Approve() }, h),
                  Button.view({ label: 'Reject', style: RejectStyle, attributes: { button: [h.Id('reject')] }, onClick: Message.Reject() }, h),
                ],
              ),
          model.error === '' ? h.p([h.Id('run-error')], []) : h.p([h.Id('run-error'), h.Role('alert')], [model.error]),
        ],
  ),
)

/** Run control as a UI contribution: the pending approval card and the run state, from `runs.watch`. */
export const RunControl = Bundle.make('RunControl', {
  Model,
  Message,
  init: () => ({ model: { runId: '', state: '', reason: '', pendingApproval: null, error: '' } }),
  update,
  subscriptions,
  view,
})

export const runControlInitial = (runId: string): Model => ({ runId, state: '', reason: '', pendingApproval: null, error: '' })
export type RunControlModel = Model
