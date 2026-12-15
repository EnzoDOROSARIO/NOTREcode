import { Command, Component } from '@effect/ui'
import { Effect, Schema } from 'effect'
import { deviceStore } from '@notrecode/web-plugin/device-store'

/**
 * The context column's presentation on this device (owner round 39): whether it is shown, folded, or as the pane's width
 * says, and which cards are folded to their one line. Kept per browser, as VS Code keeps its secondary side bar and
 * Linear its issue panel: a phone and a desk want different columns.
 */

export const ContextColumnState = Schema.Struct({
  /** `true` shown, `false` folded to its toggle, `null` as the pane's width says (shown on a wide pane). */
  open: Schema.NullOr(Schema.Boolean),
  /** The cards folded to their one line (`plugin.id`). */
  folded: Schema.Array(Schema.String),
  /** The width the person dragged it to, in px; `null` is the default (`contextColumnWidth.initial`). */
  width: Schema.NullOr(Schema.Number),
})
export type ContextColumnState = typeof ContextColumnState.Type

export const contextColumnKey = 'notrecode.context-column'

export const contextColumnDefault: ContextColumnState = { open: null, folded: [], width: null }

const store = deviceStore(contextColumnKey, ContextColumnState, contextColumnDefault)

/** What this browser kept; the default when nothing is kept, the storage is refused or the value is not ours. */
const readContextColumn = (): ContextColumnState => store.read()

/** The next state after a card is folded or unfolded. */
const foldedCard = (state: ContextColumnState, input: { readonly card: string; readonly folded: boolean }): ContextColumnState => ({
  ...state,
  folded: input.folded ? [...state.folded.filter(card => card !== input.card), input.card] : state.folded.filter(card => card !== input.card),
})

/**
 * The column's width bounds (the council's 240–520 px, VS Code's secondary side bar). A drag stops at the minimum rather
 * than folding: the handle would leave the pointer mid-drag; the head's button folds it.
 */
export const contextColumnWidth = { initial: 320, min: 240, max: 520 } as const

/** The next state after a drag of its edge (`null`: back to the default width). */
const resizedColumn = (state: ContextColumnState, width: number | null): ContextColumnState => ({
  ...state,
  width: width === null ? null : Math.min(contextColumnWidth.max, Math.max(contextColumnWidth.min, Math.round(width))),
})

/** The column's kept state on this device: read once at boot, then folded and resized cards' next state. */
export class ContextColumnStore {
  static readonly read = readContextColumn
  static readonly foldedCard = foldedCard
  static readonly resized = resizedColumn
}

/**
 * The place the column takes beside the thread: the 320 px column, or its 40 px toggle. Read from the state above alone
 * (`shell-read.ts`, `ShellRead.contextColumnPlace`), so the panel draws the box on the first paint and no card's answer can
 * move the conversation; a pane too narrow for the column shows the strip above the composer instead, which the panel's own
 * container query settles. The vocabulary lives in `@notrecode/web-plugin/context-column`, since the panel that draws the
 * box moves into `plugins/threads`; the store stays the page's.
 */
export type { ContextColumnPlace } from '@notrecode/web-plugin/context-column'

export const RememberContextColumn = Command.make('RememberContextColumn', { args: { state: ContextColumnState } }, ({ state }) =>
  Effect.sync(() => store.write(state)).pipe(Effect.as(Component.noop)),
)
