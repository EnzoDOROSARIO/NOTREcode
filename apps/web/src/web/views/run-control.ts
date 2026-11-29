import { PendingApproval, RunEvent, runsApprove, runsReject, runsWatch } from '@maocode/runs/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Mount, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { makeKeptStreams } from '../kept-streams.ts'
import { scopedId } from '../id-scope.ts'
import { runControlChannels } from './run-control-facts.ts'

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

/**
 * The card, an Effect UI island (`run-control-component.ts`): the bridge and the component load with the first thread
 * tab. Its events are this Bundle's own answers; the run it draws comes down this tab's channel (`run-control-facts.ts`).
 */
const RunControlIsland = Mount.defineStream('RunControlIsland', {
  args: { panel: Schema.String },
  messages: [Message.Approve, Message.Reject],
  execute: input =>
    Stream.unwrap(
      Effect.promise(() => import('../effect-ui/island.ts')).pipe(
        Effect.map(bridge =>
          bridge.IslandBridge.run(
            {
              load: () => import('./run-control-component.ts').then(chunk => ({ component: chunk.RunControl, events: chunk.RunControlEvents })),
              toMessage: event => (event._tag === 'Approve' ? Message.Approve() : Message.Reject()),
            },
            { panel: input.panel },
            input.element,
          ),
        ),
      ),
    ),
})

interface Inputs {
  /** The call the run is parked on, read from the thread view by the shell; absent until its event arrives. */
  readonly call: { readonly tool: string; readonly summary: string } | null
  /** The layout's panel id: the card's facts travel on this tab's own channel. */
  readonly panel: string
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  runControlChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    state: model.state,
    reason: model.reason,
    pendingApproval: model.pendingApproval,
    call: inputs.call,
    answering: model.answering,
    error: model.error,
  })
  return h.keyed('div')(`run-control:${inputs.panel}`, [h.DataAttribute('run-control-island', ''), h.OnMount(RunControlIsland({ panel: inputs.panel }))], [])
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
