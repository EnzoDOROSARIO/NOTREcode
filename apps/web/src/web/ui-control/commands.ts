import { commandInput, defineUiCommand, type UiCommand, type UiSnapshot } from '@maocode/ui-control'
import { Schema } from 'effect'
import type { IslandEntry } from '../effect-ui/islands.ts'
import type { ShellAction } from '../shell-actions.ts'
import { WebItems, WebOverlays, earlierRow } from './snapshot.ts'

/**
 * The web surface's commands (golden rule 12): every action the page offers, declared once as data with the authority
 * that may run it and the state it changes. The palette row, the key, the click and the `page.*` WebMCP tool are all
 * bindings to these ids -- `bindings.ts` holds the table -- so a driver, a replay and a person reach the same update.
 *
 * A command changes state by dispatching the Messages its binding already sends: this file declares, the controller
 * applies. That split is what lets `commands()` report what the page offers without running anything.
 */

/** A state path a command changes: `route`, `items.tabs`, `composer.length`. */
const Place = 'place'
const Overlays = 'overlays'
const Tabs = 'items.tabs'
const Attachments = 'items.attachments'
const Composer = 'composer.length'

/** Whether one of the frame's lists has a row: what a `when` may read, and nothing else. */
const listed = (list: string) => (snapshot: UiSnapshot) => snapshot.items.some(item => item.list === list)

/** Whether the frame shows one row of a list, by its id. */
const shows = (list: string, id: string) => (snapshot: UiSnapshot) => snapshot.items.some(item => item.list === list && item.id === id)

/** The focused thread tab, or `null` on the new-thread page: the shell's `currentPanel`. */
const focused = (snapshot: UiSnapshot) => snapshot.focus !== null && snapshot.items.some(item => item.list === WebItems.tabs && item.id === snapshot.focus)

interface WebCommandSpec {
  /** The state paths the command moves. A controller checks the next frame moved along them. */
  readonly affects: ReadonlyArray<string>
  /** What the frame must show for the command to apply. Absent means always. */
  readonly when?: (snapshot: UiSnapshot) => boolean
}

/**
 * One spec per shell action, by action name. A new action without one fails at load with the edit that resolves it,
 * rather than offering a palette row no driver can run deterministically.
 */
const specs = {
  'thread.new': { affects: [Place, Tabs] },
  'thread.open': { affects: [Place, Tabs] },
  'picker.open': { affects: [Overlays], when: focused },
  'settings.open': { affects: [Overlays] },
  'settings.tab': { affects: [Overlays, Tabs] },
  'settings.profiles': { affects: [Overlays] },
  'settings.section': { affects: [Overlays] },
  // Settings' Expand button: the dialog must be open, and the frame says whether it already fills the window.
  'settings.expand': { affects: ['settings.expanded'], when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.settings) },
  'approval.approve': { affects: [`items.${WebItems.approvals}`], when: listed(WebItems.approvals) },
  'approval.reject': { affects: [`items.${WebItems.approvals}`], when: listed(WebItems.approvals) },
  'review.accept': { affects: [`items.${WebItems.reviews}`], when: listed(WebItems.reviews) },
  'review.requestchanges': { affects: [`items.${WebItems.reviews}`], when: listed(WebItems.reviews) },
  'review.reject': { affects: [`items.${WebItems.reviews}`], when: listed(WebItems.reviews) },
  'composer.type': { affects: [Composer], when: focused },
  'composer.starter': { affects: [Composer], when: listed(WebItems.starters) },
  'composer.send': { affects: [Composer, Attachments, `items.${WebItems.runs}`] },
  // "Send now" interrupts the running turn and sends the draft: it needs a run to interrupt and text to send.
  'composer.sendnow': {
    affects: [Composer, Attachments, `items.${WebItems.runs}`],
    when: snapshot => listed(WebItems.runs)(snapshot) && snapshot.composerLength > 0,
  },
  'composer.pickfiles': { affects: [Attachments], when: focused },
  'composer.attach': { affects: [Attachments], when: focused },
  'composer.removeattachment': { affects: [Attachments], when: listed(WebItems.attachments) },
  // A tool row's head: it opens on the focused thread, and the frame lists the open ones (`items.tools`).
  'timeline.tool.toggle': { affects: [`items.${WebItems.tools}`], when: focused },
  // "Show earlier messages": the frame carries the row only while a page before the loaded ones is left to read.
  'timeline.earlier': { affects: [`items.${WebItems.timeline}`], when: shows(WebItems.timeline, earlierRow) },
  'budget.resume': { affects: [`items.${WebItems.runs}`] },
  // One held run, and the confirm the island's own Resume or Retry button puts before it: the button is this command's binding.
  'budget.resumerun': { affects: [`items.${WebItems.runs}`] },
  'wake.open': { affects: [Overlays], when: focused },
  'run.interrupt': { affects: [`items.${WebItems.runs}`], when: listed(WebItems.runs) },
  'theme.choose': { affects: ['theme'] },
  'zen.toggle': { affects: ['layout.zen'] },
  'panel.open': { affects: ['layout.panels'] },
  'palette.open': { affects: [Overlays] },
  'palette.tool': { affects: [Overlays] },
  'overlays.dismiss': { affects: [Overlays], when: snapshot => snapshot.overlays.length > 0 },
  'menu.toggle': { affects: [Overlays] },
  'shortcuts.open': { affects: [Overlays] },
} satisfies Record<string, WebCommandSpec>

/** A declared action no spec covers: it throws where the page loads, naming the row to add. */
class WebCommandCatalogError extends Error {
  override readonly name = 'WebCommandCatalogError'
}

/** The generated rows: one per island, bound by id to the two commands that open a panel or a Settings section. */
const generated = /^island\.[^.]+$/u

/**
 * The commands the page offers, from the actions it declares. The generated `island.*` rows are not commands: they bind
 * to `panel.open` and `settings.section` with the island's id as input (`islandBindings`), so a driver sees one command
 * per verb and every panel it can open is `panel.open` with a kind.
 */
const commandsOf = (actions: ReadonlyArray<ShellAction>): ReadonlyArray<UiCommand> =>
  actions
    .filter(action => !generated.test(action.name))
    .map(action => {
      // SAFETY: `specs` is `satisfies Record<string, WebCommandSpec>`, so any key it holds is a spec; an action it does
      // not hold is the missing-spec error below, which names the row to add.
      const spec: WebCommandSpec | undefined = specs[action.name as keyof typeof specs]
      if (spec === undefined)
        throw new WebCommandCatalogError(
          `the web action \`${action.name}\` has no command spec. Add it to \`specs\` in apps/web/src/web/ui-control/commands.ts with the state paths it changes.`,
        )
      const declaration = {
        id: WebCommands.id(action.name),
        label: action.title,
        input: commandInput(action.input),
        // A page tool is what an agent may run (`webmcpLocal`): every other action decides something a person answers.
        authority: action.webmcpLocal ? ('any' as const) : ('human' as const),
        affects: spec.affects,
      }
      return spec.when === undefined ? defineUiCommand(declaration) : defineUiCommand({ ...declaration, when: spec.when })
    })

/** Where one generated island row runs: the command id and the input that names the island. */
const islandOf = (entry: IslandEntry): { readonly id: string; readonly input: Schema.Json } =>
  entry.place === 'panel'
    ? { id: WebCommands.id('panel.open'), input: { kind: entry.id } }
    : { id: WebCommands.id('settings.section'), input: { section: `island:${entry.id}` } }

/**
 * The command a palette row or a WebMCP call stands for: the row's action name resolved to its command id, with the
 * input the row already carries -- or the island's own id when the row is one of the generated ones.
 */
const bindingOf = (name: string, input: Schema.Json, islands: ReadonlyArray<IslandEntry>): { readonly id: string; readonly input: Schema.Json } | string => {
  if (!generated.test(name)) return { id: WebCommands.id(name), input }
  const entry = islands.find(candidate => `island.${candidate.id}` === name)
  if (entry === undefined) return `\`${name}\` opens a panel this page no longer registers: reopen the palette to choose an installed view.`
  return islandOf(entry)
}

/** One key the page answers outside a field, and the command it runs. */
export interface WebKeyBinding {
  /** The key in the shell's grammar: `Mod+K`, `Escape`. */
  readonly keys: string
  /** Only while the frame shows this; absent means always. */
  readonly when?: (snapshot: UiSnapshot) => boolean
  readonly command: string
}

/** The page's commands, the bindings that reach them, and the ids they go by: one namespace, so a driver reads them here. */
export class WebCommands {
  /** The command id of a shell action: `page.<name>`, which is also the WebMCP tool's name. */
  static readonly id = (name: string) => `page.${name}`

  /** The commands the page offers, from the actions it declares. */
  static readonly of = commandsOf

  /** The command a palette row or a WebMCP call stands for. */
  static readonly binding = bindingOf

  /** The command one generated island row runs. */
  static readonly islandBinding = islandOf

  /**
   * The keys the shell answers, bound to commands: ⌘K opens the palette, `?` the shortcut sheet, Escape closes what is
   * open (or the phone drawer, which Escape reaches from the button that opened it). Everything else the page does is a
   * click or a palette row, and each of those carries its command already.
   */
  static readonly keys: ReadonlyArray<WebKeyBinding> = [
    { keys: 'Mod+K', command: WebCommands.id('palette.open') },
    // `?` is the sheet's own row (`views/shortcuts-list.ts`), answered by the shell (`shell/chrome-parts.ts`).
    { keys: '?', command: WebCommands.id('shortcuts.open') },
    { keys: 'Escape', when: snapshot => snapshot.overlays.length > 0, command: WebCommands.id('overlays.dismiss') },
    { keys: 'Escape', when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.drawer), command: WebCommands.id('menu.toggle') },
  ]
}
