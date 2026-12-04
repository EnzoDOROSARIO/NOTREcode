import { type Schema, Stream } from 'effect'
import { PluginUrl, type PluginUrlValues } from './params.ts'

const where = (): Location | undefined => (typeof globalThis.location === 'undefined' ? undefined : globalThis.location)

/**
 * A plugin island's own URL parameters as live state (`PluginUrl` names them): what the address bar carries now, a
 * write as the page's `PageUrl.write` does one, and Back and Forward. Its own module, so the page's entry, which only
 * names and reads parameters, carries none of it.
 */
export class PluginUrlState {
  /** What the address bar carries for one plugin now; nothing outside a browser (a test, a worker). */
  static current(options: { readonly plugin: string; readonly params: Schema.Struct<Schema.Struct.Fields> }) {
    return PluginUrl.read({ ...options, search: where()?.search ?? '' })
  }

  /**
   * Writes a plugin's parameters into the address bar: `push` adds a history entry, `replace` refines the current one,
   * and an unchanged search touches nothing. A no-op outside a browser.
   */
  static write(options: { readonly plugin: string; readonly values: PluginUrlValues; readonly mode?: 'push' | 'replace' }): void {
    const location = where()
    if (location === undefined || typeof globalThis.history === 'undefined') return
    const search = new URLSearchParams(location.search)
    for (const [name, value] of Object.entries(PluginUrl.patch(options))) {
      if (value === null) search.delete(name)
      else search.set(name, value)
    }
    const query = search.toString()
    const next = query === '' ? '' : `?${query}`
    if (next === location.search) return
    const url = `${location.pathname}${next}${location.hash}`
    if (options.mode === 'push') globalThis.history.pushState(null, '', url)
    else globalThis.history.replaceState(null, '', url)
  }

  /** Back and Forward: the address bar changed under the page, so an island reads its parameters again. */
  static readonly changes: Stream.Stream<void> = Stream.suspend(() =>
    typeof globalThis.window === 'undefined'
      ? Stream.empty
      : Stream.fromEventListener<PopStateEvent>(globalThis.window, 'popstate').pipe(Stream.map(() => undefined)),
  )
}
