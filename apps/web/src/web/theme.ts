import { Option, Schema } from 'effect'

/**
 * The page's theme: a scheme (`system`, `light`, `dark`) and a built-in theme from the maocode preset. It is painted
 * as two attributes on `<html>` the preset's conditions read (`data-scheme`, `data-theme`), so every `--mao-*` variable
 * and every class follows at once; plugin frames get the new tokens through `mao.theme`
 * (`@maocode/docklayout/sources`). The installation's choice is `web.theme`; the last one painted is kept in
 * `localStorage` so the next load paints it before the first frame.
 */
export const themeModes = ['system', 'light', 'dark'] as const
export const themeNames = ['default', 'warm', 'contrast'] as const

export const WebTheme = Schema.Struct({ mode: Schema.Literals(themeModes), name: Schema.Literals(themeNames) })
export type WebTheme = typeof WebTheme.Type

export const modeLabels = { system: 'System', light: 'Light', dark: 'Dark' } satisfies Readonly<Record<WebTheme['mode'], string>>

const storageKey = 'maocode.theme'
const darkQuery = '(prefers-color-scheme: dark)'

const defaultTheme: WebTheme = { mode: 'system', name: 'default' }

const decodeTheme = (value: unknown): Option.Option<WebTheme> => Schema.decodeUnknownOption(WebTheme)(value)

/** The theme this browser painted last (a page reload paints it before the installation's value arrives). */
const storedTheme = (): WebTheme => {
  try {
    const text = globalThis.localStorage?.getItem(storageKey)
    if (text === null || text === undefined) return defaultTheme
    return Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(WebTheme))(text), () => defaultTheme)
  } catch {
    return defaultTheme
  }
}

const systemScheme = (): 'light' | 'dark' => (globalThis.matchMedia?.(darkQuery).matches === true ? 'dark' : 'light')

/** The scheme a theme paints now. */
const schemeOf = (theme: WebTheme): 'light' | 'dark' => (theme.mode === 'system' ? systemScheme() : theme.mode)

/**
 * Paints a theme: `data-scheme` always (a named theme needs it to pick its dark values), `data-theme` for a named
 * one, `color-scheme` for native controls and scrollbars, the browser bar's color from the painted sidebar surface.
 */
const applyTheme = (theme: WebTheme): void => {
  const root = globalThis.document?.documentElement
  if (root === undefined) return
  const scheme = schemeOf(theme)
  root.dataset['scheme'] = scheme
  root.dataset['schemeMode'] = theme.mode
  if (theme.name === 'default') delete root.dataset['theme']
  else root.dataset['theme'] = theme.name
  root.style.colorScheme = scheme
  const surface = getComputedStyle(root).getPropertyValue('--mao-color-bg-sidebar').trim()
  if (surface !== '') for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', surface)
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(theme))
  } catch {
    // Storage refused (private mode, quota): the installation's value still repaints the next load.
  }
}

/** Calls back when the operating system's scheme changes; the returned function stops listening. */
const onSystemScheme = (listener: () => void): (() => void) => {
  const query = globalThis.matchMedia?.(darkQuery)
  if (query === undefined) return () => undefined
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

/** The theme a profile's words ask for: a mode, a colour name, or nothing when they name neither. */
interface ThemeWords {
  readonly mode?: WebTheme['mode']
  readonly name?: WebTheme['name']
}

/** The words that name a theme, in the order their precedence reads: `contrast` wins over `warm`, `warm` over the rest. */
const themeWords = [
  ['contrast', 'contrast'],
  ['warm', 'warm'],
  ['graphite', 'default'],
  ['default', 'default'],
] as const satisfies ReadonlyArray<readonly [string, WebTheme['name']]>

/** Theme words a profile may carry (`"dark"`, `"warm"`, `"light high-contrast"`, `"graphite"`): what they ask, if anything. */
const fromWords = (text: string): ThemeWords => {
  const words = text.toLowerCase().split(/[^a-z]+/u)
  const mode = themeModes.find(candidate => words.includes(candidate))
  const name = themeWords.find(([word]) => words.includes(word))?.[1]
  return { ...(mode === undefined ? {} : { mode }), ...(name === undefined ? {} : { name }) }
}

/** The next scheme of the switch: system → light → dark → system. */
const nextMode = (mode: WebTheme['mode']): WebTheme['mode'] => (mode === 'system' ? 'light' : mode === 'light' ? 'dark' : 'system')

/** Reading, painting and following the page's theme. */
export class PageTheme {
  static readonly decode = decodeTheme
  static readonly stored = storedTheme
  static readonly systemScheme = systemScheme
  static readonly schemeOf = schemeOf
  static readonly apply = applyTheme
  static readonly onSystemScheme = onSystemScheme
  static readonly nextMode = nextMode
  static readonly fromWords = fromWords
}
