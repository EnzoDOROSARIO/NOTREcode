/**
 * The page's own query parameters, read and patched without dropping the others (`?as=` picks a participant,
 * `?relay=1` connects over the relay). A view keeps the state a link should carry — the open thread, its panel,
 * the list's search — in the URL; a reload or a shared link then reopens the same place.
 */
export type UrlPatch = Readonly<Record<string, string | null>>

/** `search` with the patch applied: `null` removes a parameter, a value sets it, the other parameters keep their order. */
const withParams = (search: string, patch: UrlPatch): string => {
  const params = new URLSearchParams(search)
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) params.delete(name)
    else params.set(name, value)
  }
  const query = params.toString()
  return query === '' ? '' : `?${query}`
}

/** A parameter's value, `''` when it is absent (or empty, as a blank search is). */
const readParam = (name: string): string => {
  if (typeof globalThis.location === 'undefined') return ''
  return new URLSearchParams(globalThis.location.search).get(name) ?? ''
}

/**
 * Patches the address bar without pushing a history entry: the URL describes the page the user is on, it does not
 * add a back-button step per tab click. A no-op change touches nothing, so two views patching different parameters
 * never fight (each keeps the other's).
 */
const writeParams = (patch: UrlPatch): void => {
  if (typeof globalThis.location === 'undefined' || typeof globalThis.history === 'undefined') return
  const search = withParams(globalThis.location.search, patch)
  if (search === globalThis.location.search) return
  globalThis.history.replaceState(null, '', `${globalThis.location.pathname}${search}${globalThis.location.hash}`)
}

/** The address bar's shareable state: the open thread, its panel and the list's search. */
export class PageUrl {
  static readonly withParams = withParams
  static readonly readParam = readParam
  static readonly writeParams = writeParams
}
