import type { Msg, Model } from './model.ts'
import { TuiControl } from './ui-control.ts'
import { type Next, Update } from './update.ts'
import { type Hit, hitTest } from './view.ts'

/** Applies Messages in order, keeping every command the update asked the runtime for. */
const fold = (model: Model, messages: ReadonlyArray<Msg>): Next =>
  messages.reduce<Next>(
    (next, message) => {
      const applied = Update.apply(next.model, message)
      return { ...applied, commands: [...next.commands, ...applied.commands] }
    },
    { model, commands: [] },
  )

/**
 * One message through the update, with a mouse event resolved against `hits`, the regions of the frame the user saw
 * when they clicked: the click lands on what was drawn there, not on what a later model would draw.
 *
 * A key press first resolves through the controller (`ui-control.ts`) to the command id it runs, and the Messages that
 * command sends are what the update applies: a press and a `tui.call` naming the same command are one path, so a log of
 * presses replays as a log of calls. A press no command answers, or one the frame refuses, falls through to the update's
 * own key layer, unchanged.
 */
export const step = (model: Model, msg: Msg, hits: ReadonlyArray<Hit>): Next => {
  const routed = msg._tag === 'Input' && msg.event._tag === 'Key' ? TuiControl.keyPress(model, msg.event.key) : undefined
  if (routed !== undefined) return fold(model, routed.messages)
  return Update.apply(
    model,
    msg._tag === 'Input' && msg.event._tag === 'Mouse'
      ? { _tag: 'Pointer', action: msg.event.action, target: hitTest(hits, msg.event.x, msg.event.y), x: msg.event.x, y: msg.event.y }
      : msg,
  )
}
