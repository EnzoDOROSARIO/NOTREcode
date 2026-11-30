import type { ScreenAvailability, ScreenSpec } from '@maocode/cli-plugin/tui'
import { contributedScreens } from '../screens.gen.ts'
import { accountsScreen } from './accounts.ts'
import { checkpointsScreen } from './checkpoints.ts'
import { elsewhereScreen } from './elsewhere.ts'
import { healthScreen } from './health.ts'
import { pluginsScreen } from './plugins.ts'
import { portalsScreen } from './portals.ts'
import { processesScreen } from './processes.ts'
import { teamScreen } from './team.ts'
import { usageScreen } from './usage.ts'
import { workspacesScreen } from './workspaces.ts'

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
 * The screens the TUI offers: the ones core still hand-writes, and every plugin's `maocode.tui` row. A plugin's
 * declaration lists its screen in the palette and under its `/slash` name, and its module loads the first time the screen
 * opens, so a plugin nobody opens costs no screen code. Each core file is listed with its reason in
 * `apps/tui/test/core-screens.test.ts`.
 */
export class ScreenRegistry {
  /** The screens TUI core still offers, in palette order before the plugins' ones. */
  static readonly core: ReadonlyArray<ScreenSpec> = [
    healthScreen,
    checkpointsScreen,
    workspacesScreen,
    processesScreen,
    usageScreen,
    pluginsScreen,
    portalsScreen,
    accountsScreen,
    teamScreen,
    elsewhereScreen,
  ]

  /** The specs whose modules already loaded, so the palette's actions, the view and a reload share one spec per screen. */
  private static readonly loaded = new Map<string, ScreenSpec>()

  /** A screen by id: a core one, or a plugin's once its module loaded. */
  static readonly of = (id: string): ScreenSpec | undefined => ScreenRegistry.loaded.get(id) ?? ScreenRegistry.core.find(screen => screen.id === id)

  /** Keeps a plugin screen's loaded module for the rest of the run. */
  static readonly remember = (spec: ScreenSpec): ScreenSpec => {
    ScreenRegistry.loaded.set(spec.id, spec)
    return spec
  }

  /** The module a plugin declares for its screen, when that module has not loaded yet. */
  static readonly loader = (id: string): (() => Promise<ScreenSpec>) | undefined => contributedScreens.find(screen => screen.screen === id)?.load

  /** Every screen row, core first then each plugin's declared screens, filtered to what the connection offers. */
  static readonly entries = (model: ScreenPlace): ReadonlyArray<ScreenEntry> =>
    [
      ...ScreenRegistry.core.map(screen => ({
        id: screen.id,
        title: screen.title,
        slash: screen.slash,
        operation: screen.load.operation,
        when: screen.when,
      })),
      ...contributedScreens.map(screen => ({
        id: screen.screen,
        title: screen.title,
        slash: screen.slash,
        operation: screen.operations[0] ?? '',
        when: availableOn(screen.operations),
      })),
    ].filter(entry => entry.when === undefined || entry.when(model))
}
