import type { NotificationAction } from '@notrecode/runtime-contracts/notifications'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Match } from 'effect'

/**
 * What one OS notification shows: plain text only. Built from the event's title and subject label, never its body or
 * payload, so a command line, a path or anything the producer did not put in its title stays off the lock screen.
 */
export interface OsNotice {
  readonly title: string
  readonly message: string
  readonly actions: ReadonlyArray<NotificationAction>
  /** How long the notification may wait for a click, in milliseconds; absent waits for the daemon's default. */
  readonly timeoutMillis?: number | undefined
  /** The OS sound a routed inbox category picked; `null` or absent shows the notice silently. */
  readonly sound?: string | null | undefined
}

/** The program that shows notices on this machine, and whether it can report a clicked button. */
export type Backend =
  | { readonly _tag: 'NotifySend'; readonly command: string; readonly actions: boolean }
  | { readonly _tag: 'TerminalNotifier'; readonly command: string }
  | { readonly _tag: 'Osascript'; readonly command: string }
  | { readonly _tag: 'Command'; readonly argv: readonly [string, ...Array<string>] }

interface Invocation {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

/** notify-send renders its body as markup: `<a href>` from a browser-supplied name must stay text. */
const markupText = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** terminal-notifier reads values as property lists: a leading `[`, `(`, `{`, `"`, `<` or `-` is escaped to stay text. */
const plistText = (text: string): string => (/^[[({"<'-]/u.test(text) ? `\\${text}` : text)

/** One line of AppleScript: `display notification` needs its strings escaped, and a newline would split the literal. */
const appleScriptText = (text: string): string => text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll(/\s+/gu, ' ').trim()

/** A button label terminal-notifier splits on commas: a comma inside one label would invent a second button. */
const buttonLabel = (label: string): string => label.replaceAll(',', ' ')

/** The argv that shows `notice`. Arguments only, no shell: nothing a producer writes can run as a command. */
export const invocationOf = (backend: Backend, notice: OsNotice): Invocation => {
  const title = TextKit.clip({ text: notice.title, max: 200 })
  const message = TextKit.clip({ text: notice.message, max: 400 })
  const seconds = notice.timeoutMillis === undefined ? undefined : Math.max(1, Math.ceil(notice.timeoutMillis / 1000))
  return Match.valueTags(backend, {
    NotifySend: (notifySend): Invocation => {
      const actions = notifySend.actions ? notice.actions.map(action => `--action=${action.id}=${action.label}`) : []
      const expire = notice.timeoutMillis === undefined ? [] : [`--expire-time=${String(Math.max(1000, notice.timeoutMillis))}`]
      // `--` ends the options: a title starting with `-` is a title, not a flag.
      return {
        command: notifySend.command,
        args: ['--app-name=notrecode', '--urgency=critical', ...expire, ...actions, '--', title, markupText(message)],
      }
    },
    TerminalNotifier: (terminalNotifier): Invocation => {
      const actions =
        notice.actions.length === 0 ? [] : ['-action', notice.actions.map(action => buttonLabel(action.label)).join(','), '-timeout', String(seconds ?? 300)]
      const sound = notice.sound === undefined || notice.sound === null ? [] : ['-sound', plistText(notice.sound)]
      return { command: terminalNotifier.command, args: ['-title', plistText(title), '-message', plistText(message), ...actions, ...sound] }
    },
    Osascript: (osascript): Invocation => {
      const sound = notice.sound === undefined || notice.sound === null ? '' : ` sound name "${appleScriptText(notice.sound)}"`
      return { command: osascript.command, args: ['-e', `display notification "${appleScriptText(message)}" with title "${appleScriptText(title)}"${sound}`] }
    },
    Command: (custom): Invocation => {
      // One pass over the arguments: a title that itself contains `{message}` stays literal.
      const [command, ...rest] = custom.argv
      return {
        command,
        args: rest.map(arg => arg.replace(/\{(title|message)\}/gu, (_, key: string) => (key === 'title' ? title : message))),
      }
    },
  })
}

/**
 * The action a backend's stdout names: notify-send prints the action id, terminal-notifier the button label. A dismissed,
 * timed-out or body click (`@CLOSED`, `@TIMEOUT`, `@ACTIONCLICKED`, empty) runs nothing, and neither osascript nor a
 * forward command has a button to name.
 */
export const clickedAction = (backend: Backend, stdout: string, actions: ReadonlyArray<NotificationAction>): NotificationAction | undefined => {
  const answer = stdout.trim()
  if (answer === '' || answer.startsWith('@')) return undefined
  if (backend._tag === 'NotifySend' && backend.actions) return actions.find(action => action.id === answer)
  if (backend._tag === 'TerminalNotifier') return actions.find(action => buttonLabel(action.label) === answer)
  return undefined
}
