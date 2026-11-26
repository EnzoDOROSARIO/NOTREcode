import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › Usage: an empty Model and one message, because the view is an Effect UI island that
 * reads its own data (`usage-component.ts`). Its update and view still load with the settings chunk (`usage-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({ StartThread: {} })
export type Message = typeof Message.Type

/** What Settings › Usage tells the shell: its empty tables' "Start a thread" opens a new-thread page. */
export const StartedThread = Schema.TaggedStruct('StartedThread', {})
export type UsageOut = typeof StartedThread.Type

export interface Inputs {
  /**
   * Thread titles by id, which the shell still passes: the island reads its own titles through `threads.list`, and the
   * shell stops handing this over when `main.ts` migrates (plans/30-effect-ui.md, phase 3).
   */
  readonly titles: Readonly<Record<string, string>>
}

/**
 * The island's chunk loads the first time the shell draws this view (the Settings tab or a Usage panel), never at boot:
 * `Bundle.lazy` otherwise waits for a Message inside the bundle, and this bundle sends none before its island exists.
 */
let loadUsage: () => void = () => {}

const usage = Bundle.lazy(
  {
    name: 'Usage',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: defineView<Model, Message, Inputs>((_model, _inputs, h) => {
      loadUsage()
      return h.div([], [])
    }),
  },
  () => import('./usage-body.ts').then(chunk => chunk.body),
)

export const Usage = placeable(usage)

loadUsage = usage.load
