import { Recipes } from 'foldkit-mixins-ui'
import { css } from '../design/css.ts'

/**
 * The button styles every view picks from (DESIGN.md, "Components"): primary is the inverse fill, secondary the raised
 * outline, ghost and icon for toolbars, accent only for a selected or "next step" action, danger for destructive ones.
 * A view never builds a `Recipes.Button.style` of its own, so a variant changes in one place.
 */
export const ButtonStyles = {
  primary: Recipes.Button.style({ variant: 'primary', tone: 'neutral', size: 'md' }),
  primarySm: Recipes.Button.style({ variant: 'primary', tone: 'neutral', size: 'sm' }),
  accent: Recipes.Button.style({ variant: 'solid', tone: 'accent', size: 'md' }),
  accentSm: Recipes.Button.style({ variant: 'solid', tone: 'accent', size: 'sm' }),
  secondary: Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'md' }),
  secondarySm: Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'sm' }),
  ghost: Recipes.Button.style({ variant: 'ghost', tone: 'neutral' }),
  ghostSm: Recipes.Button.style({ variant: 'ghost', tone: 'neutral', size: 'sm' }),
  ghostXs: Recipes.Button.style({ variant: 'ghost', tone: 'neutral', size: 'xs' }),
  danger: Recipes.Button.style({ variant: 'outline', tone: 'danger', size: 'sm' }),
  dangerGhost: Recipes.Button.style({ variant: 'ghost', tone: 'danger', size: 'sm' }),
  icon: Recipes.Button.style({ variant: 'icon', tone: 'neutral' }),
  iconSm: Recipes.Button.style({ variant: 'icon', tone: 'neutral', size: 'sm' }),
  iconSquare: Recipes.Button.style({ variant: 'icon', tone: 'neutral', shape: 'square' }),
}

/**
 * What every pressable gets on top of its recipe: feedback on press (scale, not color alone), named transitions on
 * the motion tokens, and a 44 px target on a phone. Pass it through `attributes: { button: [h.Class(pressable)] }`.
 */
export const pressable = css.class({
  transitionProperty: 'background-color, color, border-color, transform, opacity',
  transitionDuration: 'fast',
  transitionTimingFunction: 'out',
  _active: { transform: 'scale(0.98)' },
  phone: { minHeight: '44px', minWidth: '44px' },
})
