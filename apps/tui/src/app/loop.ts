import type { Msg, Model } from './model.ts'
import { type Next, Update } from './update.ts'
import { type Hit, hitTest } from './view.ts'

/**
 * One message through the update, with a mouse event resolved against `hits`, the regions of the frame the user saw
 * when they clicked: the click lands on what was drawn there, not on what a later model would draw.
 */
export const step = (model: Model, msg: Msg, hits: ReadonlyArray<Hit>): Next =>
  Update.apply(
    model,
    msg._tag === 'Input' && msg.event._tag === 'Mouse'
      ? { _tag: 'Pointer', action: msg.event.action, target: hitTest(hits, msg.event.x, msg.event.y), x: msg.event.x, y: msg.event.y }
      : msg,
  )
