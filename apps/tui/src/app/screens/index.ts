import type { ScreenAvailability, ScreenSpec } from '@notrecode/cli-plugin/tui'
import { contributedScreens } from '../screens.gen.ts'

/**
 * What a screen's `when` reads: the contract's availability plus the model's `place`. `channel` is the transport — a thin
 * client reaching its own daemon is a `remote` channel — and `place` is whose server it is: `local` for this
 * installation's own (in process or its own daemon), `remote` only for a server the user chose with `--url`.
 */
export type ScreenPlace = ScreenAvailability & { readonly place?: 'local' | 'remote' | undefined }

/** Where the connection stands: the model always sets `place`; a caller naming only the channel is judged by it. */
const placeOf = (model: ScreenPlace): 'local' | 'remote' => model.place ?? model.channel

/** One palette and `/slash` row for a screen, read from declaration data only: no plugin screen code is imported. */
interface ScreenEntry {
  readonly id: string
  readonly title: string
  readonly slash: string
  /** The operation the screen loads first, printed beside its title. */
  readonly operation: string
  readonly when?: ((model: ScreenPlace) => boolean) | undefined
}

/**
 * A server someone else runs offers what it exposes: a plugin screen shows once every operation it works on is in
 * `tools.list`. This installation's own server always lists it, so an off plugin still has a discoverable screen that
 * says how to turn it on.
 */
const availableOn =
  (operations: ReadonlyArray<string>) =>
  (model: ScreenPlace): boolean =>
    placeOf(model) === 'local' || operations.every(operation => (model.tools ?? []).some(tool => tool.operation === operation))

/**
 * The screens the TUI offers: every plugin's `notrecode.tui` row. A plugin's declaration lists its screen in the palette
 * and under its `/slash` name, and its module loads the first time the screen opens, so a plugin nobody opens costs no
 * screen code. The shell writes no screen of its own (`apps/tui/test/core-screens.test.ts`).
 */
export class ScreenRegistry {
  /** The specs whose modules already loaded, so the palette's actions, the view and a reload share one spec per screen. */
  private static readonly loaded = new Map<string, ScreenSpec>()

  /** A screen by id, once its plugin's module loaded. */
  static readonly of = (id: string): ScreenSpec | undefined => ScreenRegistry.loaded.get(id)

  /** Keeps a plugin screen's loaded module for the rest of the run. */
  static readonly remember = (spec: ScreenSpec): ScreenSpec => {
    ScreenRegistry.loaded.set(spec.id, spec)
    return spec
  }

  /** The module a plugin declares for its screen, when that module has not loaded yet. */
  static readonly loader = (id: string): (() => Promise<ScreenSpec>) | undefined => contributedScreens.find(screen => screen.screen === id)?.load

  /** Every plugin's declared screen row, filtered to what the connection offers. */
  static readonly entries = (model: ScreenPlace): ReadonlyArray<ScreenEntry> =>
    contributedScreens
      .map(screen => ({
        id: screen.screen,
        title: screen.title,
        slash: screen.slash,
        operation: screen.operations[0] ?? '',
        when: (model: ScreenPlace) => (screen.needsThread !== true || model.selected !== null) && availableOn(screen.operations)(model),
      }))
      .filter(entry => entry.when(model))
}
