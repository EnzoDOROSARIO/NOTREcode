import { Effect, Schema, Stream } from 'effect'

/**
 * The installable app (PWA): the service worker that lets the shell start offline (`public/sw.js`), and the browser's
 * install prompt, which the shell offers as a button once the browser says the app can be installed.
 */
interface InstallPrompt extends Event {
  readonly prompt: () => Promise<unknown>
  readonly userChoice: Promise<{ readonly outcome: string }>
}

const isInstallPrompt = (event: Event): event is InstallPrompt => 'prompt' in event && typeof event.prompt === 'function'

let deferred: InstallPrompt | undefined

export const InstallEvent = Schema.Literals(['available', 'installed'])

/** `available` when the browser offers installation (the event is kept for `promptInstall`), `installed` once done. */
export const installEvents: Stream.Stream<typeof InstallEvent.Type> =
  typeof window === 'undefined'
    ? Stream.empty
    : Stream.merge(
        Stream.fromEventListener<Event>(window, 'beforeinstallprompt').pipe(
          Stream.filter(isInstallPrompt),
          Stream.map(event => {
            // The browser's own mini-infobar would show beside the shell's button: one way to install, the shell's.
            event.preventDefault()
            deferred = event
            return 'available' as const
          }),
        ),
        Stream.fromEventListener<Event>(window, 'appinstalled').pipe(
          Stream.map(() => {
            deferred = undefined
            return 'installed' as const
          }),
        ),
      )

/** Shows the browser's install dialog; the answer is `accepted`, `dismissed`, or `unavailable` after a reload. */
export const promptInstall = Effect.promise(async () => {
  // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot: `deferred` is cleared before the prompt resolves
  const event = deferred
  if (event === undefined) return 'unavailable'
  deferred = undefined
  await event.prompt()
  return (await event.userChoice).outcome
})

/** Registers the service worker; a page served over plain HTTP from a LAN address is not a secure context and has none. */
export const registerServiceWorker = () => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !globalThis.isSecureContext) return
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error: unknown) => console.warn('maocode: the offline shell is unavailable', error))
}
