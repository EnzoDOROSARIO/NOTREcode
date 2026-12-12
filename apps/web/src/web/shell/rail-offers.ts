import { Command, Component } from '@effect/ui'
import { Effect, Option, Schema } from 'effect'

/**
 * A plugin's panel kind asking for a place in the left sidebar's rail (`PanelKind.rail`): the shell offers such a kind
 * one tab per device, and once offered the tab is the person's, so a closed one is not put back.
 */

/** The storage key holding the kinds this device was already offered. */
export const railOfferedKey = 'notrecode.rail.offered'

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)))

/** The kinds this device was already offered: `[]` when nothing is stored, or when there is no storage to read. */
export const readRailOffered = (): ReadonlyArray<string> => {
  try {
    const stored = globalThis.localStorage.getItem(railOfferedKey)
    if (stored === null) return []
    return Option.getOrElse(decodeStored(stored), () => [])
  } catch {
    return []
  }
}

/** Writes the kinds the shell offered, so a closed tab is not put back on the next visit. */
export const RememberRailOffered = Command.make('RememberRailOffered', { args: { kinds: Schema.Array(Schema.String) } }, ({ kinds }) =>
  Effect.sync(() => {
    try {
      globalThis.localStorage.setItem(railOfferedKey, JSON.stringify(kinds))
    } catch {
      // No storage: the offer comes back next visit rather than never.
    }
  }).pipe(Effect.as(Component.noop)),
)

/**
 * The kinds to put in the rail: those asking for one, that the layout does not draw yet (a kind already drawn anywhere is
 * no longer the shell's to place) and that this device never offered, in registry order.
 */
export const railToOffer = (options: {
  readonly kinds: ReadonlyArray<{ readonly id: string; readonly rail?: boolean }>
  readonly open: ReadonlyArray<string>
  readonly offered: ReadonlyArray<string>
}): ReadonlyArray<string> =>
  options.kinds.flatMap(kind => (kind.rail === true && !options.open.includes(kind.id) && !options.offered.includes(kind.id) ? [kind.id] : []))
