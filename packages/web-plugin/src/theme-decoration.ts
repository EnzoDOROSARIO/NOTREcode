/**
 * A theme's decoration (dshfiles' backdrop: a scene, the koi pond, Dracula's night sky): the default export of the
 * `./theme/*` module a `Theme` contribution names. The page hands it an empty element filling the area behind the
 * conversation; it draws the picture `name` names there and returns how to take it down. `moving` is false when the
 * person turned motion off or the system asks for reduced motion: the decoration then draws its resting
 * picture and runs no timer, worker or animation. `frameRate` is the most frames a second it may draw: the theme's
 * declared `animation.fps`, capped by the person's pick beside Motion (`web.theme.fps`); 0 for a still decoration.
 * An animated one is easiest written with `defineAnimatedTheme` (`./theme-scene.ts`).
 */
export interface ThemeDecorationOptions {
  readonly host: HTMLElement
  readonly name: string
  readonly scheme: 'light' | 'dark'
  readonly moving: boolean
  readonly frameRate: number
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
