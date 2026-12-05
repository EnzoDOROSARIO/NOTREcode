import { Effect } from 'effect'

/**
 * A page that outlives its build. `mao serve` restarted on a new build serves new content-hashed chunks and none of the
 * old ones, so a page opened before the restart fails the first lazy import it has not made yet ("Failed to fetch
 * dynamically imported module …/assets/thread-list-….js"). Vite's answer is `vite:preloadError` plus a reload; Vercel's
 * skew protection and Linear compare the served build with the running one and reload at a quiet moment. This page does
 * the same: it reads the served `/` (never cached), compares its content-hashed entry module with its own, and when they
 * differ reloads once, after the person stops typing. The URL is the page's address, the layout is saved as it changes
 * and drafts are synced on each keystroke, so a reload keeps all three.
 */

/** The entry module a page was built around: Vite names it by content hash, so a new build is a new name. */
const entryOf = (html: string) => /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/u.exec(html)?.[1]

/** The served build this page already reloaded for: a second failure under that build is a real failure, not skew. */
const reloadedKey = 'maocode-reloaded-for-build'

/** How long the page waits after the last keystroke or composition before it reloads under the person. */
const quietMillis = 1_500

/**
 * Reloads once nobody has typed for `quietMillis` and no composition is open, or at once when the page is hidden. The
 * page reloads, so its listeners go with it.
 */
const reloadWhenQuiet = () => {
  let composing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    if (!composing) timer = setTimeout(() => globalThis.location.reload(), quietMillis)
  }
  const heard = (event: Event) => {
    if (event.type === 'compositionstart' || event.type === 'compositionend') composing = event.type === 'compositionstart'
    if (event.type === 'visibilitychange' && document.visibilityState === 'hidden' && !composing) globalThis.location.reload()
    arm()
  }
  for (const type of ['input', 'compositionstart', 'compositionend', 'visibilitychange']) document.addEventListener(type, heard, true)
  arm()
}

/**
 * `true` once the page decided to reload onto a newer build: the served `/` (never cached) names another entry module
 * than this page's, and the page has not reloaded for that build yet.
 */
const reloadForNewBuild = async (): Promise<boolean> => {
  const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' }).catch(() => undefined)
  const served = response?.ok === true ? entryOf(await response.text()) : undefined
  const own = document.querySelector('script[type="module"][src]')?.getAttribute('src')
  if (served === undefined || own == null || served === own || sessionStorage.getItem(reloadedKey) === served) return false
  sessionStorage.setItem(reloadedKey, served)
  reloadWhenQuiet()
  return true
}

const checked = Effect.promise(reloadForNewBuild)

export const BuildSkew = {
  /**
   * What a failed lazy import does instead of showing its error: `retry` the same import when the served build is this
   * page's own (a dropped connection), or `reloading` when a newer build replaced it.
   */
  recoverLoad: (): Effect.Effect<'retry' | 'reloading'> => Effect.map(checked, reloading => (reloading ? 'reloading' : 'retry')),
  /** After the connection came back: the server may have restarted on a new build, so check before anything fails. */
  afterReconnect: Effect.asVoid(checked),
  /** Vite reports every failed chunk preload, the shell's own lazy imports included, as `vite:preloadError`. */
  watchPreloadErrors: (): void => {
    globalThis.addEventListener('vite:preloadError', () => void reloadForNewBuild())
  },
}
