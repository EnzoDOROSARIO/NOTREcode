import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › Harnesses: an empty Model and one message, because the view is an Effect UI island that
 * reads the local CLI inventory and updates what this installation can (`harnesses-component.ts`). Its update and view
 * load with the settings chunk (`harnesses-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

/** The island tells the shell nothing: it acts through `harness.*` and draws its own result. */
export const Message = defineMessageUnion({ Mounted: {} })
export type Message = typeof Message.Type

/** The island's chunk loads the first time the shell draws this view, never at boot. */
let loadHarnesses: () => void = () => {}

const harnesses = Bundle.lazy(
  {
    name: 'Harnesses',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: defineView<Model, Message>((_model, h) => {
      loadHarnesses()
      return h.div([], [])
    }),
  },
  () => import('./harnesses-body.ts').then(chunk => chunk.body),
)

export const Harnesses = placeable(harnesses)

loadHarnesses = harnesses.load
