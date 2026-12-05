/**
 * A theme's decoration (dshfiles' backdrop: a scene, the koi pond, Dracula's night sky): the default export of the
 * `./theme/*` module a `Theme` contribution names. The page hands it an empty element filling the area behind the
 * conversation; it draws the picture `name` names there and returns how to take it down. `moving` is false unless the
 * person turned motion on and the system does not ask for reduced motion: the decoration then draws its resting
 * picture and runs no timer, worker or animation. `frameRate` is the cap the person picked beside Motion
 * (`web.theme.fps`); `undefined` leaves the decoration its own.
 */
interface ThemeDecorationOptions {
  readonly host: HTMLElement
  readonly name: string
  readonly scheme: 'light' | 'dark'
  readonly moving: boolean
  readonly frameRate: number | undefined
}

export interface ThemeDecoration {
  readonly _tag: 'ThemeDecoration'
  readonly decorate: (options: ThemeDecorationOptions) => () => void
}

export const defineThemeDecoration = (decorate: ThemeDecoration['decorate']): ThemeDecoration => ({ _tag: 'ThemeDecoration', decorate })

/** Whether a loaded module's default export is a decoration (an island module exports a component instead). */
export const isThemeDecoration = (value: unknown): value is ThemeDecoration =>
  typeof value === 'object' &&
  value !== null &&
  '_tag' in value &&
  value._tag === 'ThemeDecoration' &&
  'decorate' in value &&
  typeof value.decorate === 'function'
