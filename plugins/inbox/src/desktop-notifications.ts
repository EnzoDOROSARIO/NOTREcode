import { contribute, definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { type PlatformError } from 'effect/PlatformError'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type AttentionItem, type AttentionKind, attentionKinds, notificationsDeliver } from './contracts.ts'

export interface DesktopNotificationsOptions {
  /**
   * Off by default: showing OS notifications is a user choice, and a plugin that spawns a process must be switched on
   * explicitly. `desktopNotificationsPlugin({ enabled: true })` is the whole opt-in.
   */
  readonly enabled?: boolean
  /** The executable that shows the notification. `osascript` on macOS; a custom path or a test double may be given. */
  readonly command?: string
  /** Which kinds pop up. Every kind by default; narrow it to the ones the user wants to be interrupted for. */
  readonly kinds?: ReadonlyArray<AttentionKind>
}

/** One line of AppleScript: `display notification` needs its strings escaped, and a newline would split the literal. */
const appleScriptText = (text: string): string => text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll(/\s+/gu, ' ').trim()

const desktopNotificationScript = (item: AttentionItem, sound: string | null): string =>
  `display notification "${appleScriptText(item.body)}" with title "${appleScriptText(item.title)}"${sound === null ? '' : ` sound name "${appleScriptText(sound)}"`}`

/**
 * Shows one notification through the platform's script runner (`osascript` on macOS). Returns whether the command
 * exited successfully; a missing `osascript` or a non-macOS host fails with a `PlatformError`, which the plugin turns
 * into a warning: the item is already in the inbox, so a failed popup loses nothing.
 */
export const deliverDesktopNotification =
  (options: { readonly command?: string } = {}) =>
  (
    item: AttentionItem,
    /** The OS sound name the item's category picked; `null` shows the popup silently. */
    sound: string | null = null,
  ): Effect.Effect<boolean, PlatformError, ChildProcessSpawner.ChildProcessSpawner> =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const handle = yield* spawner.spawn(
          ChildProcess.make(options.command ?? 'osascript', ['-e', desktopNotificationScript(item, sound)], {
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
          }),
        )
        const code = yield* handle.exitCode
        return Number(code) === 0
      }),
    )

/**
 * Delivers inbox items as desktop notifications by observing `notifications.deliver`. Off by default; macOS only in
 * practice, with `command` overridable. The kernel's `observe` phase isolates it: a failed popup never fails the send
 * that recorded the item.
 */
export const desktopNotificationsPlugin = (options: DesktopNotificationsOptions = {}) =>
  definePlugin({
    id: 'desktop-notifications',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      if (options.enabled !== true) return []
      // Captured from setup: invoke-time context carries Kernel, not the platform services the kernel was built with.
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const kinds = new Set(options.kinds ?? attentionKinds)
      const command = options.command
      return [
        contribute(notificationsDeliver).observe({
          name: 'desktop',
          tap: event => {
            if (event._tag !== 'Succeeded') return Effect.void
            const { item, notify, route } = event.input
            // The route decides where a notification goes; a desktop-only category records its row as read.
            if (!notify || item.participant.kind !== 'human' || !kinds.has(item.kind)) return Effect.void
            // The category decides whether the desktop tap runs at all; `kinds` stays the narrower opt-out.
            if (!route.channels.includes('desktop')) return Effect.void
            return deliverDesktopNotification(command === undefined ? {} : { command })(item, route.sound).pipe(
              Effect.asVoid,
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.catch(error =>
                Effect.logWarning('desktop notification was not shown; the item is still in the inbox', {
                  error: error.message,
                  hint: 'desktop notifications need macOS (`osascript`); set `command` to another runner or read the inbox instead',
                }),
              ),
            )
          },
        }),
      ]
    }),
  })
