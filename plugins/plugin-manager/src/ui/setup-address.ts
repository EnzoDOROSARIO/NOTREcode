import { addressChanges } from '@notrecode/web-plugin/address-changes'
import { PanelUrl } from '@notrecode/web-plugin/url-state'

/**
 * The setup page's place in the address bar: `?setup` opens it (a brand-new installation's first visit, `notre setup`'s
 * link, Settings › Setup), `?setup=<screen>` names its screen (`setup-screens.ts`), so a reload and the browser's Back
 * stay in the flow. The one module that reads and writes the parameter; the other parameters ride along untouched.
 */
const name = 'setup'

const where = (): Location | undefined => (typeof globalThis.location === 'undefined' ? undefined : globalThis.location)

/** The screen the address bar names; `''` is the first one. */
const screen = (): string => new URLSearchParams(where()?.search ?? '').get(name) ?? ''

/**
 * Names a screen in the address bar: `push` adds a history entry (Continue, Back: the browser's Back walks the flow),
 * `replace` refines the current one (a resumed place). An unchanged address touches nothing.
 */
const place = (options: { readonly screen: string; readonly mode: 'push' | 'replace' }): void => {
  const location = where()
  if (location === undefined || typeof globalThis.history === 'undefined') return
  const search = PanelUrl.apply({ search: location.search, patch: { [name]: options.screen } })
  if (search === location.search) return
  const url = `${location.pathname}${search}${location.hash}`
  if (options.mode === 'push') globalThis.history.pushState(null, '', url)
  else globalThis.history.replaceState(null, '', url)
}

/** A full load of the page at `patch`: the hand-over between the setup page and the app. */
const load = (options: { readonly patch: Readonly<Record<string, string | null>>; readonly mode: 'push' | 'replace' }): void => {
  const location = where()
  if (location === undefined) return
  const url = `${location.pathname}${PanelUrl.apply({ search: location.search, patch: options.patch })}`
  if (options.mode === 'replace') location.replace(url)
  else location.assign(url)
}

/** The first visit hands over to the setup page, taking the current entry's place so Back does not come back to it. */
const open = (): void => load({ patch: { [name]: '' }, mode: 'replace' })

/** Leaves the setup page for the app: the thread the flow created when there is one, else the new-thread page. */
const leave = (thread: string): void => load({ patch: { [name]: null, thread: thread === '' ? null : thread }, mode: 'push' })

export class SetupAddress {
  static readonly screen = screen
  static readonly place = place
  static readonly open = open
  static readonly leave = leave
  /** Back and Forward: the browser moved to another screen under the page. */
  static readonly changes = addressChanges
}
