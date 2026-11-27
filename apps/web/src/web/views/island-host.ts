import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Params } from '@maocode/docklayout'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of a registered island (`effect-ui/islands.ts`): an empty Model and one Message, because the view is
 * an Effect UI root that reads its own data (`effect-ui/island.ts`). A panel or a Settings tab passes the entry and the
 * panel's params as view inputs; its body loads the first time the shell draws one (`views/island-host-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

/**
 * What an island tells the shell: open the panel it names, with those params. `Loaded` is the host's own: sent once after
 * the first island is drawn, so the body replaces the placeholder (see `drawn` below).
 */
export const Message = defineMessageUnion({ OpenPanel: { kind: Schema.String, params: Params }, Loaded: {} })
export type Message = typeof Message.Type

/** What the host tells the shell: the panel an island asked for, which only the shell can hand to the layout. */
export const OpenedPanel = Schema.TaggedStruct('OpenedPanel', { kind: Schema.String, params: Params })
export type IslandHostOut = typeof OpenedPanel.Type

/**
 * Which island a panel or a Settings tab draws, and with which params: the entry's id, never the entry itself, because a
 * Foldkit `viewInputs` may hold data only — an `IslandEntry` carries `icon` and `load` functions (`foldkit/html/submodel`)
 * and the shell looks the entry up in `islands` by id.
 */
export interface IslandPanelInputs {
  readonly id: string
  readonly params: Params
}

/**
 * Resolved by the first draw of the placeholder, so the host's chunk loads the first time the shell draws an island (a
 * panel or its Settings section), never at boot. The Subscription then sends `Loaded`: `Bundle.lazy` loads its body on a
 * Message and hands the shell a new Model, and Foldkit redraws only on a new Model. A bare `load()` from the view drew
 * nothing until some unrelated Message arrived (an island opened from the Settings list stayed an empty `div`).
 */
const drawn = Promise.withResolvers<void>()

export const islandHost = Bundle.lazy(
  {
    name: 'IslandHost',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    subscriptions: () =>
      Subscription.make<Model, Message>()(_entry => ({
        islandHostLoaded: Subscription.persistentEntry(Stream.fromEffect(Effect.promise(() => drawn.promise).pipe(Effect.as(Message.Loaded())))),
      })),
    while: defineView<Model, Message, IslandPanelInputs>((_model, _inputs, h) => {
      drawn.resolve()
      return h.div([], [])
    }),
  },
  () => import('./island-host-body.ts').then(chunk => chunk.body),
)

export const IslandHost = placeable(islandHost)
