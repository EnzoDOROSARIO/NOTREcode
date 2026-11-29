import { Effect, Schema, Stream } from 'effect'
import { Command, Mount, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { scopedId } from '../id-scope.ts'
import { KernelClient } from '../kernel-client.ts'
import { Choice, Wake, wakeMenuChannels } from './wake-menu-facts.ts'

export const Model = Schema.Struct({
  open: Schema.Boolean,
  /** The thread the menu was opened for; its wakes are what the list shows. */
  threadId: Schema.String,
  wakes: Schema.Array(Wake),
  pr: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Toggled: { threadId: Schema.String },
  /** The palette's "Wake me when…": opens the menu, never closes it. */
  Opened: { threadId: Schema.String },
  Closed: {},
  Listed: { wakes: Schema.Array(Wake) },
  Chose: { choice: Choice },
  TypedPr: { value: Schema.String },
  Cancelled: { id: Schema.String },
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

interface Inputs {
  /** The open thread; the menu only shows once a thread exists. */
  readonly threadId: string
  /** The run the header shows, so "when this run finishes" can name it. */
  readonly runId: string
  readonly runActive: boolean
  /** The layout's panel id: the menu's facts travel on this tab's own channel (`wake-menu-facts.ts`). */
  readonly panel: string
}

/** The wake contract loads with the first call, not with the page (plans/17 WB7): the header draws its button before any wake exists. */
const wakeContract = Effect.promise(() => import('@maocode/triggers/contracts'))

const listWakes = (threadId: string) =>
  wakeContract.pipe(
    Effect.flatMap(({ triggersList }) => KernelClient.use(client => client.invoke(triggersList, { threadId, enabled: true }))),
    Effect.map(triggers => Message.Listed({ wakes: triggers.map(trigger => ({ id: trigger.id, summary: trigger.summary })) })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  )

const List = Command.define('ListWakes', {
  args: { threadId: Schema.String },
  messages: [Message.Listed, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) => listWakes(threadId),
})

const Create = Command.define('CreateWake', {
  args: { threadId: Schema.String, choice: Choice },
  messages: [Message.Listed, Message.Failed],
  execute: ({ threadId, choice }: { readonly threadId: string; readonly choice: Choice }) =>
    wakeContract.pipe(
      Effect.flatMap(({ wakeMe }) => KernelClient.use(client => client.invoke(wakeMe, { threadId, ...choice }))),
      Effect.andThen(listWakes(threadId)),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const Cancel = Command.define('CancelWake', {
  args: { threadId: Schema.String, id: Schema.String },
  messages: [Message.Listed, Message.Failed],
  execute: ({ threadId, id }: { readonly threadId: string; readonly id: string }) =>
    wakeContract.pipe(
      Effect.flatMap(({ triggersDisable }) => KernelClient.use(client => client.invoke(triggersDisable, { id }))),
      Effect.andThen(listWakes(threadId)),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Toggled: ({ threadId }) =>
      model.open
        ? { model: { ...model, open: false } }
        : { model: { ...model, open: true, threadId, wakes: [], busy: true, error: '' }, commands: [List({ threadId })] },
    Opened: ({ threadId }) =>
      model.open ? { model } : { model: { ...model, open: true, threadId, wakes: [], busy: true, error: '' }, commands: [List({ threadId })] },
    Closed: () => ({ model: { ...model, open: false } }),
    Listed: ({ wakes }) => ({ model: { ...model, wakes, busy: false, error: '' } }),
    Chose: ({ choice }) =>
      model.busy || model.threadId === ''
        ? { model }
        : { model: { ...model, busy: true, error: '', pr: choice.on === 'pr' ? '' : model.pr }, commands: [Create({ threadId: model.threadId, choice })] },
    TypedPr: ({ value }) => ({ model: { ...model, pr: value } }),
    Cancelled: ({ id }) => (model.busy ? { model } : { model: { ...model, busy: true }, commands: [Cancel({ threadId: model.threadId, id })] }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

/**
 * The button and its menu, an Effect UI island (`wake-menu-component.ts`). Its events are this menu's own messages; what
 * it draws comes down this tab's channel (`wake-menu-facts.ts`), published on every draw below.
 */
const WakeMenuIsland = Mount.defineStream('WakeMenuIsland', {
  args: { panel: Schema.String },
  messages: [Message.Toggled, Message.Closed, Message.Chose, Message.TypedPr, Message.Cancelled],
  execute: input =>
    Stream.unwrap(
      Effect.promise(() => import('../effect-ui/island.ts')).pipe(
        Effect.map(bridge =>
          bridge.IslandBridge.run(
            {
              load: () => import('./wake-menu-component.ts').then(chunk => ({ component: chunk.WakeMenu, events: chunk.WakeMenuEvents })),
              toMessage: event => {
                switch (event._tag) {
                  case 'Toggled':
                    return Message.Toggled({ threadId: event.threadId })
                  case 'Closed':
                    return Message.Closed()
                  case 'Chose':
                    return Message.Chose({ choice: event.choice })
                  case 'TypedPr':
                    return Message.TypedPr({ value: event.value })
                  case 'Cancelled':
                    return Message.Cancelled({ id: event.id })
                }
              },
            },
            { panel: input.panel },
            input.element,
          ),
        ),
      ),
    ),
})

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  wakeMenuChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    threadId: inputs.threadId,
    runId: inputs.runId,
    runActive: inputs.runActive,
    open: model.open,
    wakes: model.wakes,
    pr: model.pr,
    busy: model.busy,
    error: model.error,
  })
  return h.keyed('div')(`wake-menu:${inputs.panel}`, [h.DataAttribute('wake-menu-island', ''), h.OnMount(WakeMenuIsland({ panel: inputs.panel }))], [])
})

/**
 * "Wake me when…" on the thread header: schedule (`wake.me`), list and cancel the thread's wake-ups. The thread panel
 * keeps the menu's state, because the palette opens it and the ui-control snapshot reports it; the button and the menu
 * are an Effect UI island, and the wake contract loads with the first call (plans/17 WB7).
 */
export const WakeMenu = Bundle.make('WakeMenu', { Model, Message, init: () => ({ model: wakeMenuInitial }), update, view })

export const wakeMenuInitial: Model = { open: false, threadId: '', wakes: [], pr: '', busy: false, error: '' }

/** The message that opens the menu for a thread, for the shell's command palette. */
export const openWakeMenu = (threadId: string) => Message.Opened({ threadId })
