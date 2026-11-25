import { Schema } from 'effect'
import { DropTarget, GroupId, PanelId, Rect } from './layout/schema.ts'

/** The pointer gesture's snapshot as the Model holds it; the machine that moves it lives in `gesture.ts`, with the body. */

/** Pixels a pressed tab must travel before it becomes a drag, so a click never moves a panel. */
export const dragThreshold = 4

export const GestureState = Schema.Literals(['idle', 'pressed', 'dragging', 'resizing', 'movingFloat'])
export type GestureState = typeof GestureState.Type

export const GestureContext = Schema.Struct({
  panel: Schema.NullOr(PanelId),
  group: Schema.NullOr(GroupId),
  /** The resized branch's path and the boundary after child `index`. */
  path: Schema.Array(Schema.Int),
  index: Schema.Int,
  startX: Schema.Number,
  startY: Schema.Number,
  x: Schema.Number,
  y: Schema.Number,
  target: Schema.NullOr(DropTarget),
  /** The resized branch's sizes when the press started: a move sets sizes from these, so rounding never drifts. */
  startSizes: Schema.Array(Schema.Number),
  startRect: Schema.NullOr(Rect),
})
export type GestureContext = typeof GestureContext.Type

export const Gesture = Schema.Struct({ value: GestureState, context: GestureContext })
export type Gesture = typeof Gesture.Type

export const idleContext: GestureContext = {
  panel: null,
  group: null,
  path: [],
  index: 0,
  startX: 0,
  startY: 0,
  x: 0,
  y: 0,
  target: null,
  startSizes: [],
  startRect: null,
}

export const idleGesture: Gesture = { value: 'idle', context: idleContext }
