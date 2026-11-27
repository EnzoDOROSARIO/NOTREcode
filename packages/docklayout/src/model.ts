import { Schema } from 'effect'
import type { Html } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Gesture } from './gesture-schema.ts'
import { DockSide, DropTarget, LayoutShape, type Panel, Rect, LayoutDocumentShape } from './layout/schema.ts'
import type { Params } from './registry.ts'

/**
 * The layout Bundle's Model: the layout, each hosted body's state, the pointer gesture and what the page shows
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
  /** The saved layouts listed in the group menu (read when it opens) and the name typed to save the current one. */
  presets: Schema.Array(Schema.Struct({ name: Schema.String, panels: Schema.Int })),
  presetName: Schema.String,
  /** The split-tree group focused last: a panel opened while a dock has focus lands there, not in the dock. */
  mainGroup: Schema.NullOr(Schema.String),
  /** Panels shown most recently first (not saved): on a phone, closing the shown panel goes back to the one before it. */
  recent: Schema.Array(Schema.String),
  /** The panel zen mode shows alone (not saved: the layout is untouched while it shows, so leaving restores it). */
  zen: Schema.NullOr(Schema.String),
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
  'toggleLeft',
  'toggleRight',
  'zen',
])
export type KeyCommand = typeof KeyCommand.Type

/** `toLeft` / `toRight` move the group's active tab into a side dock, `toMain` moves a dock's tab into the split tree. */
export const GroupAction = Schema.Literals(['splitRight', 'splitDown', 'float', 'dock', 'maximize', 'close', 'toLeft', 'toRight', 'toMain', 'zen'])
export type GroupAction = typeof GroupAction.Type

const point = { x: Schema.Number, y: Schema.Number }

export const Message = defineMessageUnion({
  Restored: { document: Schema.NullOr(LayoutDocumentShape), notice: Schema.String },
  SaveDue: { revision: Schema.Int },
  Saved: { revision: Schema.Int },
  SaveFailed: { message: Schema.String },
  OpenedPanel: {
    kind: Schema.String,
    params: Schema.Record(Schema.String, Schema.Json),
    title: Schema.optionalKey(Schema.String),
    to: Schema.optionalKey(DropTarget),
    /** Show the instance in the focused panel when that panel is of the same kind, instead of opening a tab. */
    replace: Schema.optionalKey(Schema.Boolean),
    /** Show the instance in this panel when it is of the same kind (a panel retargeting itself), instead of the focused one. */
    panel: Schema.optionalKey(Schema.String),
  },
  PressedTab: { panel: Schema.String, ...point, button: Schema.Number },
  ClosedTab: { panel: Schema.String },
  /** Showing a tab focuses it: the click, the keyboard and the palette all land the caret on the tab. */
  ActivatedTab: { panel: Schema.String },
  FocusedGroup: { group: Schema.String },
  /** A rail item clicked: shows its panel, or collapses the dock when it is the one already shown. */
  ClickedRail: { panel: Schema.String },
  ToggledDock: { side: DockSide },
  PressedDockSplitter: { side: DockSide, ...point },
  NudgedDock: { side: DockSide, delta: Schema.Number },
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
  /** A fresh instance was drawn: its init State is kept and its init Commands run. */
  StartedBody: { instance: Schema.String, body: Schema.String, input: Schema.Unknown },
  ResetLayout: {},
  AppliedDocument: { document: LayoutDocumentShape },
  LoadedPresets: { presets: Schema.Array(Schema.Struct({ name: Schema.String, panels: Schema.Int })) },
  TypedPresetName: { value: Schema.String },
  SavedPreset: {},
  ChosePreset: { name: Schema.String },
  PresetDone: { notice: Schema.String },
  FocusedElement: {},
})
export type Message = typeof Message.Type

/** What the shell gives the layout view. Both are optional: a page of hosted kinds needs neither. */
export interface ViewInputs {
  /** Draws a panel whose kind has no hosted body (the shell's own views); it runs in the shell's boundary. */
  readonly panelView?: (panel: Panel) => Html
  /** A live title for a panel (a thread's current name); `undefined` falls back to the panel's own title, then its kind's. */
  readonly panelTitle?: (panel: Panel) => string | undefined
  /**
   * On a phone, a control drawn before the panel switcher for the shown panel (the shell's drawer button when that
   * panel has none of its own); `null` draws nothing, and a single panel then shows no switcher.
   */
  readonly phoneLead?: (panel: Panel | undefined) => Html | null
  /** Drawn in the main area when it holds no panel (the shell's "New thread"); default a short line. */
  readonly emptyMain?: () => Html
  /** Drawn at the foot of a dock's rail (the shell's Settings button and connection dot on the left). */
  readonly railFoot?: (side: 'left' | 'right') => Html | null
  /** Draws one slot's items instead of the layout (place the same Bundle again with `viewIn`). */
  readonly slot?: {
    readonly name: string
    readonly input: Params
    readonly key?: string
    /** Draw only this item (a settings section shown as its own tab); default every item in order. */
    readonly item?: string
  }
}
