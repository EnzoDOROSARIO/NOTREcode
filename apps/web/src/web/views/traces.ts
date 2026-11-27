import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › Traces: an empty Model and one message, because the view is an Effect UI island that
 * reads its own data (`traces-component.ts`). Its update and view still load with the settings chunk (`traces-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({ StartThread: {} })
export type Message = typeof Message.Type

/** What Settings › Traces tells the shell: its empty list's "Start a thread" opens a new-thread page. */
export const StartedThread = Schema.TaggedStruct('StartedThread', {})
export type TracesOut = typeof StartedThread.Type

/**
 * The island's chunk loads the first time the shell draws this view (the Settings tab or the Traces panel), never at
 * boot: `Bundle.lazy` otherwise waits for a Message inside the bundle, and this bundle sends none before its island
 * exists.
 */
let loadTraces: () => void = () => {}

const traces = Bundle.lazy(
  {
    name: 'Traces',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: defineView<Model, Message>((_model, h) => {
      loadTraces()
      return h.div([], [])
    }),
  },
  () => import('./traces-body.ts').then(chunk => chunk.body),
)

export const Traces = placeable(traces)

loadTraces = traces.load
