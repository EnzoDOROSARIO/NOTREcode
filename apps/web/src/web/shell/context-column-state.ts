import { Command, Component } from '@effect/ui'
import { Effect, Option, Schema } from 'effect'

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
})
export type ContextColumnState = typeof ContextColumnState.Type

export const contextColumnKey = 'maocode.context-column'

export const contextColumnDefault: ContextColumnState = { open: null, folded: [] }

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(ContextColumnState))

/** What this browser kept; the default when nothing is kept, the storage is refused or the value is not ours. */
export const readContextColumn = (): ContextColumnState => {
  try {
    return Option.getOrElse(decode(globalThis.localStorage.getItem(contextColumnKey) ?? ''), () => contextColumnDefault)
  } catch {
    return contextColumnDefault
  }
}

/** The next state after a card is folded or unfolded. */
export const foldedCard = (state: ContextColumnState, input: { readonly card: string; readonly folded: boolean }): ContextColumnState => ({
  ...state,
  folded: input.folded ? [...state.folded.filter(card => card !== input.card), input.card] : state.folded.filter(card => card !== input.card),
})

/**
 * The place the column takes beside the thread: the 320 px column, or its 40 px toggle. Read from the state above alone
 * (`shell-read.ts`, `ShellRead.contextColumnPlace`), so the panel draws the box on the first paint and no card's answer can
 * move the conversation; a pane too narrow for the column shows the strip above the composer instead, which the panel's own
 * container query settles.
 */
export type ContextColumnPlace = 'column' | 'folded'

export const RememberContextColumn = Command.make('RememberContextColumn', { args: { state: ContextColumnState } }, ({ state }) =>
  Effect.sync(() => {
    try {
      globalThis.localStorage.setItem(contextColumnKey, JSON.stringify(state))
    } catch {
      // No storage: the column comes back as the pane's width says.
    }
  }).pipe(Effect.as(Component.noop)),
)
