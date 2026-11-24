import { Schema } from 'effect'
import type { Html } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Gesture } from './gesture-schema.ts'
import { DropTarget, LayoutShape, type Panel, Rect, WorkbenchDocumentShape } from './layout/schema.ts'
import type { Params } from './registry.ts'

/**
 * The workbench Bundle's Model: the layout, each hosted body's state, the pointer gesture and what the page shows
 * (phone mode, an open menu). Hosted states are checked by their body's Schema whenever they cross into it, so the
 * Model holds them as `Unknown`; `stored` keeps a restored instance's encoded state until its body has loaded.
 */
export const Model = Schema.Struct({
  layout: LayoutShape,
  states: Schema.Record(Schema.String, Schema.Unknown),
  stored: Schema.Record(Schema.String, Schema.Json),
  /** Body keys (kind ids, `slot:` keys) whose code has loaded: a change redraws what was waiting for it. */
  loaded: Schema.Array(Schema.String),
  /** Body keys whose load failed, with the reason, so the panel says what to do instead of spinning. */
  failed: Schema.Record(Schema.String, Schema.String),
  gesture: Gesture,
  phone: Schema.Boolean,
  /** `menu:<group>` (group actions) or `tabs:<group>` (every tab of a crowded strip). */
  menu: Schema.NullOr(Schema.String),
  /** `false` until the saved layout was read (or there was none): nothing is saved before that. */
  restored: Schema.Boolean,
  /** Bumped by every change worth saving; the save subscription debounces on it. */
  revision: Schema.Int,
  saved: Schema.Int,
  notice: Schema.String,
  kinds: Schema.Int,
})
export type Model = typeof Model.Type

export const KeyCommand = Schema.Literals([
  'focusNext',
  'focusPrevious',
  'nextTab',
  'previousTab',
  'splitRight',
  'splitDown',
  'moveLeft',
  'moveRight',
  'moveUp',
  'moveDown',
  'closeTab',
  'maximize',
  'float',
])
export type KeyCommand = typeof KeyCommand.Type

export const GroupAction = Schema.Literals(['splitRight', 'splitDown', 'float', 'dock', 'maximize', 'close'])
export type GroupAction = typeof GroupAction.Type

const point = { x: Schema.Number, y: Schema.Number }

export const Message = defineMessageUnion({
  Restored: { document: Schema.NullOr(WorkbenchDocumentShape), notice: Schema.String },
  SaveDue: { revision: Schema.Int },
  Saved: { revision: Schema.Int },
  SaveFailed: { message: Schema.String },
  OpenedPanel: {
    kind: Schema.String,
    params: Schema.Record(Schema.String, Schema.Json),
    title: Schema.optionalKey(Schema.String),
    to: Schema.optionalKey(DropTarget),
  },
  PressedTab: { panel: Schema.String, ...point, button: Schema.Number },
  ClosedTab: { panel: Schema.String },
  ActivatedTab: { panel: Schema.String, focus: Schema.Boolean },
  FocusedGroup: { group: Schema.String },
  PressedSplitter: { path: Schema.Array(Schema.Int), index: Schema.Int, ...point },
  NudgedSplitter: { path: Schema.Array(Schema.Int), index: Schema.Int, delta: Schema.Number },
  EqualizedSplitter: { path: Schema.Array(Schema.Int) },
  PressedFloating: { group: Schema.String, ...point },
  PointerMoved: {
    ...point,
    target: Schema.NullOr(DropTarget),
    /** The resized branch's extent along its orientation, in pixels. */
    extent: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  },
  PointerReleased: {},
  GestureCancelled: {},
  Pressed: { command: KeyCommand },
  ChoseGroupAction: { group: Schema.String, action: GroupAction },
  ToggledMenu: { menu: Schema.NullOr(Schema.String) },
  MovedFloating: { group: Schema.String, rect: Rect },
  ChangedViewport: { phone: Schema.Boolean },
  ChangedKinds: { version: Schema.Int },
  ShownBody: { key: Schema.String },
  LoadedBody: { key: Schema.String },
  FailedBody: { key: Schema.String, message: Schema.String },
  GotBodyMessage: { instance: Schema.String, body: Schema.String, input: Schema.Unknown, message: Schema.Unknown },
  ResetLayout: {},
  AppliedDocument: { document: WorkbenchDocumentShape },
  FocusedElement: {},
})
export type Message = typeof Message.Type

/** What the shell gives the workbench view. Both are optional: a page of hosted kinds needs neither. */
export interface ViewInputs {
  /** Draws a panel whose kind has no hosted body (the shell's own views); it runs in the shell's boundary. */
  readonly panelView?: (panel: Panel) => Html
  /** Draws one slot's items instead of the layout (place the same Bundle again with `viewIn`). */
  readonly slot?: { readonly name: string; readonly input: Params; readonly key?: string }
}
