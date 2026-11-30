/**
 * The keyboard shortcuts the shell answers (`plans/onboarding.md`, chunk G), as data: the sheet lists these, and
 * `test/shortcuts.effect.test.ts` reads `main.ts`, the composer and the palette and fails when a real binding is missing
 * here or a row names a key those handlers do not bind. Each row also names the page commands its key runs
 * (`apps/web/src/web/ui-control/commands.ts`, golden rule 12), so the sheet prints the id a script or a driver calls and
 * `test/shortcuts-commands.test.ts` fails when a row names one the controller does not register. The list cannot drift
 * from the handlers or from the command catalog without a red test.
 *
 * Own module because only the sheet's chunk reads it: the host (`shortcuts.ts`) is in the entry, this list is not.
 */
export interface Shortcut {
  /** The keys pressed together, in the shell's own grammar: `Mod` is ⌘ on Apple and Ctrl elsewhere. */
  readonly keys: ReadonlyArray<string>
  readonly action: string
  /**
   * The page commands the key runs, in order, by the id the controller registers. Empty when the page registers no
   * command for the key because it acts inside the focused field or row instead: the composer's newline, a list's cursor,
   * the row a list already selected.
   */
  readonly commands: ReadonlyArray<string>
}

export interface ShortcutGroup {
  readonly title: string
  readonly shortcuts: ReadonlyArray<Shortcut>
}

export const shortcutGroups: ReadonlyArray<ShortcutGroup> = [
  {
    title: 'Anywhere',
    shortcuts: [
      { keys: ['Mod', 'K'], action: 'Open the command palette', commands: ['page.palette.open'] },
      { keys: ['Escape'], action: 'Close the palette, the picker or the app menu', commands: ['page.overlays.dismiss'] },
      { keys: ['?'], action: 'Show this sheet', commands: ['page.shortcuts.open'] },
    ],
  },
  {
    title: 'Composer',
    shortcuts: [
      { keys: ['Enter'], action: 'Send the message, or steer the running turn', commands: ['page.composer.send'] },
      { keys: ['Shift', 'Enter'], action: 'Start a new line', commands: [] },
      // Interrupting is one command and sending the queued text is the next: the key runs both, in this order.
      { keys: ['Mod', 'Enter'], action: 'Interrupt the running turn and send now', commands: ['page.run.interrupt', 'page.composer.send'] },
    ],
  },
  {
    title: 'Lists and panels',
    shortcuts: [
      { keys: ['ArrowUp'], action: 'Move up through the rows', commands: [] },
      { keys: ['ArrowDown'], action: 'Move down through the rows', commands: [] },
      // Which command a row runs is the row's own: the key runs the selected row's, whatever that is.
      { keys: ['Enter'], action: 'Run the selected row', commands: [] },
      { keys: ['Escape'], action: 'Clear the search or close the panel', commands: ['page.overlays.dismiss'] },
      { keys: ['Mod', 'Enter'], action: 'Open the thread in a new tab', commands: ['page.thread.open'] },
    ],
  },
]

/** Whether the sheet already names a binding the shell hands it, in the shell's `Mod+K` grammar. */
export const listsBinding = (binding: string): boolean => shortcutGroups.some(group => group.shortcuts.some(shortcut => shortcut.keys.join('+') === binding))
