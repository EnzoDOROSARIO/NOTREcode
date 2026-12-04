import { pageCommandId } from './palette-command.ts'

/**
 * The keys the page answers outside a field whatever the frame shows, as data bound to command ids, and the one
 * formatter that prints them. Its own module so the page's first chunk (the chrome's tips) reads it without the command
 * catalog; `commands.ts` puts the keys that depend on the frame (Escape, the palette's closing ⌘K) in front of these.
 */

/** One key and the command it runs. */
interface PlainBinding {
  /** The key in the shell's grammar: `Mod+K`, `G N`. */
  readonly keys: string
  readonly command: string
}

/**
 * `?` opens the shortcut sheet. `G N` and `G S` are sequences -- `shell/key-sequence.ts` reads the two keys one after
 * the other and sends the joined name the shell looks up here, so a sequence is a binding like any other.
 */
const bindings: ReadonlyArray<PlainBinding> = [
  { keys: 'Mod+K', command: pageCommandId('palette.open') },
  // `?` is the sheet's own row (`views/shortcuts-list.ts`), answered by the shell (`shell/chrome-parts.ts`).
  { keys: '?', command: pageCommandId('shortcuts.open') },
  // Go to: two keys in turn, not a chord (`shell/key-sequence.ts` folds them and sends `G N`).
  { keys: 'G N', command: pageCommandId('thread.new') },
  { keys: 'G S', command: pageCommandId('settings.open') },
  // Linear's `/` searches; Slack's and VS Code's Alt+↑/↓ step through conversations (a queued message keeps them).
  { keys: '/', command: pageCommandId('threads.search.focus') },
  { keys: 'Alt+ArrowUp', command: pageCommandId('thread.previous') },
  { keys: 'Alt+ArrowDown', command: pageCommandId('thread.next') },
]

/** One key, as the user's keyboard prints it: `Mod` resolves to ⌘ or Ctrl, the arrows to their glyphs. */
const keyLabel = (key: string, apple: boolean): string => {
  if (key === 'Mod') return apple ? '⌘' : 'Ctrl'
  if (key === 'ArrowUp') return '↑'
  if (key === 'ArrowDown') return '↓'
  if (key === 'Shift') return '⇧'
  return key
}

/**
 * A binding's keys, one entry per key cap, and whether they are pressed in turn: `G N` is a sequence ("G then N"),
 * `Mod+K` a chord. The shell's grammar joins a sequence with a space and a chord with `+`.
 */
const keyCaps = (binding: string, apple: boolean) => {
  const sequence = binding.includes(' ')
  return { caps: binding.split(sequence ? ' ' : '+').map(key => keyLabel(key, apple)), sequence }
}

/** The page's key bindings and how to print them: the sheet, the palette's key column and the chrome's tips. */
export class WebKeys {
  static readonly bindings = bindings

  /** The keys that always run a command, for the palette row and the tip that print them (Linear's tooltips). */
  static readonly keysOf = (command: string): ReadonlyArray<string> => bindings.filter(binding => binding.command === command).map(binding => binding.keys)

  /** Whether this keyboard prints ⌘ for `Mod`: Apple's do, every other one prints Ctrl. */
  static readonly appleKeyboard = (): boolean => /mac|iphone|ipad/iu.test(`${globalThis.navigator?.platform ?? ''} ${globalThis.navigator?.userAgent ?? ''}`)

  static readonly keyCaps = keyCaps

  /** A binding as one line of text, for a tip or the sheet: `⌘+K`, `G then N`, `Alt+↓`. */
  static readonly bindingLabel = (binding: string, apple: boolean): string => {
    const keys = keyCaps(binding, apple)
    return keys.caps.join(keys.sequence ? ' then ' : '+')
  }

  /**
   * A chord in `aria-keyshortcuts`' grammar (`Meta+K`, `Control+K`, `Alt+ArrowDown`); a sequence has none, since the
   * attribute separates alternatives with the space a sequence would need.
   */
  static readonly ariaKeys = (binding: string, apple: boolean): string | undefined =>
    binding.includes(' ') ? undefined : binding.replace(/^Mod\+/u, apple ? 'Meta+' : 'Control+')
}
