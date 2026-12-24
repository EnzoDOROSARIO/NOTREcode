import { Schema } from 'effect'
import { deviceStore } from './device-store.ts'

/** The strips above the composer a person opens and closes. */
export type FoldedStrip = 'subagents' | 'working' | 'goal' | 'automations' | 'queue'

/** The presses this browser keeps across a reload, the oldest dropped first. */
const keptPresses = 200
const pressed = deviceStore('notrecode.strip-folds', Schema.Record(Schema.String, Schema.Boolean), {})

/** The places this page remembers drawing. */
const keptDrawn = 500
const drawn = new Map<string, boolean>()

/** Where a strip sits: the panel (tab) that draws it, its thread, and its turn for a list each turn draws its own copy of. */
export interface StripPlace {
  readonly panel: string
  readonly thread: string
  readonly turn?: string
}

const keyOf = (strip: FoldedStrip, place: StripPlace) => [strip, place.panel, place.thread, place.turn ?? ''].join('\u0000')

const draw = (key: string, open: boolean) => {
  drawn.delete(key)
  drawn.set(key, open)
  const oldest = drawn.keys().next()
  if (drawn.size > keptDrawn && oldest.done !== true) drawn.delete(oldest.value)
}

/**
 * Whether a strip above the composer is open, by panel and thread (owner 2026-12-23: "the subagents panel
 * keeps re-opening/closing"), so two tabs on one thread fold apart (AGENTS.md, Writing plugins 7). A strip is an island the page mounts again at each turn, tab switch and reload, so a fold kept in
 * its model is lost there: this keeps it for the page, and a person's press for the next load too. Only a press changes
 * it. `places` are the names one strip goes by, the widest first; the first one known answers.
 */
export class StripFold {
  /** The state this page last drew, else the person's last press from an earlier load; `undefined` when neither is known. */
  static readonly read = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>): boolean | undefined => {
    const keys = places.map(place => keyOf(strip, place))
    const stored = pressed.read()
    for (const key of keys) {
      const open = drawn.get(key) ?? stored[key]
      if (open !== undefined) return open
    }
    return undefined
  }

  /** The state a strip mounts with: the known one, else `open`, which every later mount on this page then keeps. */
  static readonly mount = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, open: boolean): boolean => {
    const state = StripFold.read(strip, places) ?? open
    for (const place of places) draw(keyOf(strip, place), state)
    return state
  }

  /** The person opened or closed the strip. */
  static readonly press = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, open: boolean): void => {
    const keys = places.map(place => keyOf(strip, place))
    for (const key of keys) draw(key, open)
    const others = Object.entries(pressed.read()).filter(([key]) => !keys.includes(key))
    pressed.write(Object.fromEntries([...others, ...keys.map(key => [key, open] as const)].slice(-keptPresses)))
  }

  /** What a reload forgets: the page's memory, never the person's presses. */
  static readonly forgetPage = (): void => drawn.clear()
}
