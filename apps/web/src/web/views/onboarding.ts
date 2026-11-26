import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of the first-run screen: an empty Model and one message, because the card is an Effect UI island that
 * reads and writes its own setup state (`onboarding-component.ts`). Its update and view load with the empty page
 * (`onboarding-body.ts`), right after boot.
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

/** The island tells the shell nothing: every action ends in its own DOM. */
export const Message = defineMessageUnion({ Mounted: {} })
export type Message = typeof Message.Type

/** The island's chunk loads the first time the shell draws this view, never at boot. */
let loadOnboarding: () => void = () => {}

const onboarding = Bundle.lazy(
  {
    name: 'Onboarding',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: defineView<Model, Message>((_model, h) => {
      loadOnboarding()
      return h.div([], [])
    }),
  },
  () => import('./onboarding-body.ts').then(chunk => chunk.body),
)

export const Onboarding = placeable(onboarding)

loadOnboarding = onboarding.load
