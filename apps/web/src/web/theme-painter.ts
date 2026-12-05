import { ThemeColors } from '@maocode/design/theme'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { isThemeDecoration } from '@maocode/web-plugin/theme-decoration'
import { Effect } from 'effect'
import { KernelClient } from './kernel-client.ts'
import { PageTheme, type WebTheme } from './theme.ts'

/**
 * A contributed theme painted, as a lazy chunk the theme part loads the first time one shows: its `Theme` entry from
 * `ui.contributions`, its rules (`ThemeColors.css`) painted and kept for the next load, and its decoration.
 *
 * The one decoration a contributed theme draws (dshfiles' backdrop): a fixed layer behind the page, which shows only
 * through the panes that let it (`data-decorated` on `<html>`: the conversation's pane, under its reading veil, see
 * base.css). A lazy chunk of its own, with the decorations table it reads, loaded the first time a decorated theme shows.
 */
interface Shown {
  readonly key: string
  readonly stop: () => void
}

const hostId = 'mao-theme-decoration'
let shown: Shown | undefined

const host = () => {
  const found = document.getElementById(hostId)
  if (found !== null) return found
  const element = document.createElement('div')
  element.id = hostId
  element.setAttribute('aria-hidden', 'true')
  document.body.prepend(element)
  return element
}

const hide = () => {
  shown?.stop()
  shown = undefined
  delete document.documentElement.dataset['decorated']
  document.getElementById(hostId)?.remove()
}

/**
 * Draws a theme's decoration, or takes the current one down for `undefined`; the same request again is a no-op, and one
 * no longer `current` once its chunk arrives draws nothing.
 */
const showDecoration = async (request: {
  readonly decoration: { readonly module: string; readonly name: string } | undefined
  readonly scheme: 'light' | 'dark'
  readonly moving: boolean
  readonly current: () => boolean
  readonly frameRate: number | undefined
}): Promise<void> => {
  const decoration = request.decoration
  if (decoration === undefined) return hide()
  const key = `${decoration.module}#${decoration.name}#${request.scheme}#${String(request.moving)}#${String(request.frameRate)}`
  if (shown?.key === key) return
  const { themeDecorations } = await import('./theme-decorations.gen.ts')
  const load = Object.entries(themeDecorations).find(([specifier]) => specifier === decoration.module)?.[1]
  const module = load === undefined ? undefined : await load()
  if (!request.current()) return
  hide()
  if (module === undefined || !isThemeDecoration(module.default)) return
  const stop = module.default.decorate({ host: host(), name: decoration.name, scheme: request.scheme, moving: request.moving, frameRate: request.frameRate })
  shown = { key, stop }
  document.documentElement.dataset['decorated'] = ''
}

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

/**
 * Paints `theme`: a contributed one's rules and decoration for the scheme painted (moving only with motion on and no
 * reduced-motion request); a built-in one, or one no plugin contributes any more, takes the decoration down. A paint
 * no longer `current` (a newer one started while it read the contributions) paints nothing. Answers whether a
 * decoration is up.
 */
export const paintTheme = Effect.fn('theme paint')(function* (request: { readonly theme: WebTheme; readonly current: () => boolean }) {
  const theme = request.theme
  const entries = PageTheme.isBuiltIn(theme.name) ? [] : yield* KernelClient.use(client => client.invoke(uiContributions, {}))
  if (!request.current()) return shown !== undefined
  const entry = entries.find(found => found._tag === 'Theme' && found.id === theme.name)
  if (entry?._tag !== 'Theme') {
    hide()
    return false
  }
  const css = ThemeColors.css({ id: entry.id, light: entry.light?.colors, dark: entry.dark?.colors })
  PageTheme.writeCss(css)
  // Kept for the next load, which paints it before the page connects; then once more, so the browser bar takes its colour.
  yield* Effect.try(() => globalThis.localStorage?.setItem(PageTheme.cssKey, css)).pipe(Effect.ignore)
  PageTheme.apply(theme)
  const scheme = PageTheme.schemeOf(theme)
  const decoration = entry[scheme]?.decoration
  yield* Effect.promise(() =>
    showDecoration({
      decoration,
      scheme,
      moving: decoration?.moves === true && theme.motion === true && !reducedMotion(),
      frameRate: theme.fps,
      current: request.current,
    }),
  )
  return decoration !== undefined
})
