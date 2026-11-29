import { Command, Component, UiSchema } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Effect, Layer, Schema } from 'effect'
import { describeError } from '../../errors.ts'
import { scopedId } from '../../id-scope.ts'
import { KernelClient } from '../../kernel-client.ts'
import type { WakeMenuEvents } from '../../views/wake-menu-component.ts'
import { Choice, Wake, wakeMenuChannels } from '../../views/wake-menu-facts.ts'

/** Loaded with the first panel that draws it, as the islands were: the page's entry carries none of them. */
const WakeMenu = Component.lazy('WakeMenu', () => import('../../views/wake-menu-component.ts').then(module => module.WakeMenu))

/**
 * "Wake me when…" as a part of the Effect UI shell (`plans/work/effect-ui-phase4.md` §6): open, the thread it was
 * opened for, its enabled wakes, the PR draft, busy and error. The palette opens it and the ui-control snapshot reports
 * it, so the state stays in the shell's composed Model; the button and the menu are `wake-menu-component.ts`, and the
 * wake contract loads with the first call (plans/17 WB7).
 */
export const WakeMenuModel = Schema.Struct({
  open: Schema.Boolean,
  /** The thread the menu was opened for; its wakes are what the list shows. */
  threadId: Schema.String,
  wakes: Schema.Array(Wake),
  pr: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type WakeMenuModel = typeof WakeMenuModel.Type

export const WakeMenuMessage = UiSchema.TaggedEnum({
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
export type WakeMenuMessage = typeof WakeMenuMessage.Type

const wakeContract = Effect.promise(() => import('@maocode/triggers/contracts'))

const listWakes = (client: KernelClient['Service'], threadId: string) =>
  wakeContract.pipe(
    Effect.flatMap(({ triggersList }) => client.invoke(triggersList, { threadId, enabled: true })),
    Effect.map(triggers => WakeMenuMessage.Listed({ wakes: triggers.map(trigger => ({ id: trigger.id, summary: trigger.summary })) })),
    Effect.catch(error => Effect.succeed(WakeMenuMessage.Failed({ message: describeError(error) }))),
  )

class ListWakes extends Command.Service<ListWakes>()('ListWakes', { args: { threadId: Schema.String }, success: WakeMenuMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) => listWakes(client, threadId)
    }),
  )
}

class CreateWake extends Command.Service<CreateWake>()('CreateWake', { args: { threadId: Schema.String, choice: Choice }, success: WakeMenuMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, choice }) =>
        wakeContract.pipe(
          Effect.flatMap(({ wakeMe }) => client.invoke(wakeMe, { threadId, ...choice })),
          Effect.andThen(listWakes(client, threadId)),
          Effect.catch(error => Effect.succeed(WakeMenuMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

class CancelWake extends Command.Service<CancelWake>()('CancelWake', {
  args: { threadId: Schema.String, id: Schema.String },
  success: WakeMenuMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, id }) =>
        wakeContract.pipe(
          Effect.flatMap(({ triggersDisable }) => client.invoke(triggersDisable, { id })),
          Effect.andThen(listWakes(client, threadId)),
          Effect.catch(error => Effect.succeed(WakeMenuMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** What the wake menu's Commands need: the page's connection. */
const layer = Layer.mergeAll(ListWakes.layer, CreateWake.layer, CancelWake.layer)

interface WakeMenuStep {
  readonly model: WakeMenuModel
  readonly commands: ReadonlyArray<Command.Command<WakeMenuMessage, ListWakes | CreateWake | CancelWake>>
}

const initial: WakeMenuModel = { open: false, threadId: '', wakes: [], pr: '', busy: false, error: '' }

const opening = (model: WakeMenuModel, threadId: string): WakeMenuStep => ({
  model: { ...model, open: true, threadId, wakes: [], busy: true, error: '' },
  commands: [ListWakes.make({ threadId })],
})

const update = (model: WakeMenuModel, message: WakeMenuMessage): WakeMenuStep => {
  switch (message._tag) {
    case 'Toggled':
      return model.open ? { model: { ...model, open: false }, commands: [] } : opening(model, message.threadId)
    case 'Opened':
      return model.open ? { model, commands: [] } : opening(model, message.threadId)
    case 'Closed':
      return { model: { ...model, open: false }, commands: [] }
    case 'Listed':
      return { model: { ...model, wakes: message.wakes, busy: false, error: '' }, commands: [] }
    case 'Chose':
      return model.busy || model.threadId === ''
        ? { model, commands: [] }
        : {
            model: { ...model, busy: true, error: '', pr: message.choice.on === 'pr' ? '' : model.pr },
            commands: [CreateWake.make({ threadId: model.threadId, choice: message.choice })],
          }
    case 'TypedPr':
      return { model: { ...model, pr: message.value }, commands: [] }
    case 'Cancelled':
      return model.busy
        ? { model, commands: [] }
        : { model: { ...model, busy: true }, commands: [CancelWake.make({ threadId: model.threadId, id: message.id })] }
    case 'Failed':
      return { model: { ...model, busy: false, error: message.message }, commands: [] }
  }
}

interface WakeMenuInputs<M> {
  /** The open thread; the menu only shows once a thread exists. */
  readonly threadId: string
  /** The run the header shows, so "when this run finishes" can name it. */
  readonly runId: string
  readonly runActive: boolean
  /** The layout's panel id: the menu's facts travel on this tab's own channel (`wake-menu-facts.ts`). */
  readonly panel: string
  readonly wrap: (message: WakeMenuMessage) => M
}

const fromEvent = (event: typeof WakeMenuEvents.Type): WakeMenuMessage => {
  switch (event._tag) {
    case 'Toggled':
      return WakeMenuMessage.Toggled({ threadId: event.threadId })
    case 'Closed':
      return WakeMenuMessage.Closed()
    case 'Chose':
      return WakeMenuMessage.Chose({ choice: event.choice })
    case 'TypedPr':
      return WakeMenuMessage.TypedPr({ value: event.value })
    case 'Cancelled':
      return WakeMenuMessage.Cancelled({ id: event.id })
  }
}

/** The menu's host: this draw's wakes, published on the tab's channel the menu reads. */
const view = <M>(h: Html.H<M>, model: WakeMenuModel, inputs: WakeMenuInputs<M>) => {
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
  return h.div
    .key(`wake-menu:${inputs.panel}`)
    .attr('data-wake-menu-island', '')
    .children(WakeMenu(h, { key: `wake-menu:${inputs.panel}`, props: { panel: inputs.panel }, onEmit: event => inputs.wrap(fromEvent(event)) }))
}

/** The wake menu part: what the shell root calls for each thread panel. */
export class WakeMenuPart {
  static readonly layer = layer
  static readonly initial = initial
  /** The message that opens the menu for a thread, for the shell's command palette. */
  static readonly open = (threadId: string) => WakeMenuMessage.Opened({ threadId })
  static readonly update = update
  static readonly view = view
}
