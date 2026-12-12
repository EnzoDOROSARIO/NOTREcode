import { Command, Component } from '@effect/ui'
import { Effect, Schema } from 'effect'

/**
 * The thread tab this device used last: after a reload with another kind of tab focused, the chrome (composer keys,
 * palette, page title) acts on it instead of on whichever thread tab the layout lists first.
 */

/** The storage key holding the panel id of the last thread tab used. */
export const lastThreadPanelKey = 'notrecode.thread.last-panel'

/** The stored panel id: `''` when nothing is stored, or when there is no storage to read. */
export const readLastThreadPanel = (): string => {
  try {
    return globalThis.localStorage.getItem(lastThreadPanelKey) ?? ''
  } catch {
    return ''
  }
}

export const RememberLastThreadPanel = Command.make('RememberLastThreadPanel', { args: { panel: Schema.String } }, ({ panel }) =>
  Effect.sync(() => {
    try {
      globalThis.localStorage.setItem(lastThreadPanelKey, panel)
    } catch {
      // No storage: the next load falls back to the first thread tab.
    }
  }).pipe(Effect.as(Component.noop)),
)
