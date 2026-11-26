import { Schema } from 'effect'
import { Subscription } from 'foldkit'
import * as Dom from 'foldkit/dom'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The `?` sheet's host (`plans/onboarding.md`, chunk G): it answers `?` anywhere outside a field and Escape while it is
 * open, and draws nothing until it is opened, so the sheet's list (`shortcuts-list.ts`), its Effect UI component and
 * `@effect/ui` all load on the first open, never with the page.
 */
export const Model = Schema.Struct({ open: Schema.Boolean })
export type Model = typeof Model.Type

export const Message = defineMessageUnion({ Toggled: {}, Opened: {}, Closed: {} })
export type Message = typeof Message.Type

const subscriptions = () =>
  Subscription.make<Model, Message>()(entry => ({
    keys: entry(
      { open: Schema.Boolean },
      {
        modelToDependencies: model => ({ open: model.open }),
        dependenciesToStream: ({ open }) =>
          Dom.streamFromKeyBindings<Message>({
            bindings: [
              { keys: '?', mapEvent: () => Message.Toggled() },
              // Escape must work with the focus in the sheet's search field, so it is allowed while typing.
              { keys: 'Escape', whileTyping: 'Allow', isEnabled: open, mapEvent: () => Message.Closed() },
            ],
          }),
      },
    ),
  }))

let loadShortcuts: () => void = () => {}

const shortcuts = Bundle.lazy(
  {
    name: 'Shortcuts',
    Model,
    Message,
    init: () => ({ model: { open: false }, commands: [] }),
    subscriptions,
    // Closed: draw nothing and load no chunk. Open: the body loads, then the sheet's own Effect UI island mounts.
    while: defineView<Model, Message>((model, h) => {
      if (model.open) loadShortcuts()
      return h.div([], [])
    }),
  },
  () => import('./shortcuts-body.ts').then(chunk => chunk.body),
)

export const Shortcuts = placeable(shortcuts)

loadShortcuts = shortcuts.load
