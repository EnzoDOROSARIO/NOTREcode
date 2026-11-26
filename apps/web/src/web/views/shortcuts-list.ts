/**
 * The keyboard shortcuts the shell answers (`plans/onboarding.md`, chunk G), as data: the sheet lists these, and
 * `test/shortcuts.effect.test.ts` reads `main.ts`, the composer and the palette and fails when a real binding is missing
 * here or a row names a key those handlers do not bind. The list cannot drift from the handlers without a red test.
 *
 * Own module because only the sheet's chunk reads it: the host (`shortcuts.ts`) is in the entry, this list is not.
 */
export interface Shortcut {
  /** The keys pressed together, in the shell's own grammar: `Mod` is ⌘ on Apple and Ctrl elsewhere. */
  readonly keys: ReadonlyArray<string>
  readonly action: string
}

export interface ShortcutGroup {
  readonly title: string
  readonly shortcuts: ReadonlyArray<Shortcut>
}

export const shortcutGroups: ReadonlyArray<ShortcutGroup> = [
  {
    title: 'Anywhere',
    shortcuts: [
      { keys: ['Mod', 'K'], action: 'Open the command palette' },
      { keys: ['Escape'], action: 'Close the palette, the picker or the app menu' },
      { keys: ['?'], action: 'Show this sheet' },
    ],
  },
  {
    title: 'Composer',
    shortcuts: [
      { keys: ['Enter'], action: 'Send the message, or steer the running turn' },
      { keys: ['Shift', 'Enter'], action: 'Start a new line' },
      { keys: ['Mod', 'Enter'], action: 'Interrupt the running turn and send now' },
    ],
  },
  {
    title: 'Lists and panels',
    shortcuts: [
      { keys: ['ArrowUp'], action: 'Move up through the rows' },
      { keys: ['ArrowDown'], action: 'Move down through the rows' },
      { keys: ['Enter'], action: 'Run the selected row' },
      { keys: ['Escape'], action: 'Clear the search or close the panel' },
      { keys: ['Mod', 'Enter'], action: 'Open the thread in a new tab' },
    ],
  },
]

/** Whether the sheet already names a binding the shell hands it, in the shell's `Mod+K` grammar. */
export const listsBinding = (binding: string): boolean => shortcutGroups.some(group => group.shortcuts.some(shortcut => shortcut.keys.join('+') === binding))
