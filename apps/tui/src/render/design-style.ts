/**
 * The design tokens as cell styles: the TUI's side of the YumCSS notrecode preset. A `DesignStyle` speaks the design
 * system's vocabulary (semantic colors, the spacing scale, weight and decoration); this module resolves it into the
 * renderer's `Style` at the terminal's color depth, plus the cell quantities the TUI's own layout reads.
 *
 * Unlike `yumcss/opentui`, which throws on a property it cannot represent, the vocabulary here simply has no
 * `borderRadius`, `fontSize` or grid property: passing one is a type error before any code runs.
 */
import { semanticColors, spacingTokens, type OpaqueSemanticColor, type SpacingStep, type ThemeName } from '@notrecode/design/tokens'
import { type ColorDepth, Colors, type Rgb, type Style } from './style.ts'

/** One cell on the 4 px grid `yumcss/opentui` uses: 4 px of the spacing scale is one terminal column. */
const cellSize = 4

/** The three weights the design system names; a terminal has one step above regular, so medium and semibold are bold. */
type FontWeight = 'normal' | 'medium' | 'semibold'

/** A style in the design system's vocabulary: what one of the TUI's cells can actually paint. */
export interface DesignStyle {
  /** A semantic color the preset paints opaquely (`fg`, `fg-muted`, `accent-ink`, `danger`, …), never a raw ramp. */
  readonly color?: OpaqueSemanticColor
  readonly backgroundColor?: OpaqueSemanticColor
  readonly fontWeight?: FontWeight
  readonly fontStyle?: 'normal' | 'italic'
  readonly textDecoration?: 'none' | 'underline'
  readonly dim?: boolean
  readonly inverse?: boolean
  /** Space between the box and its content, from the preset's spacing scale, resolved to cells. */
  readonly padding?: SpacingStep
  /** Space between stacked rows, from the preset's spacing scale, resolved to cells. */
  readonly gap?: SpacingStep
  /** `false` or absent draws no box; a semantic color turns it on and colors the line. */
  readonly border?: false | OpaqueSemanticColor
}

/** Padding in terminal cells: `x` is the inline (left and right) amount, `y` the block (top and bottom) amount. */
interface CellPadding {
  readonly x: number
  readonly y: number
}

interface DesignBorder {
  /** The line style: colored at `truecolor`/`256`/`16`, the empty style at `none` (the box still draws). */
  readonly color: Style
}

interface ResolvedDesignStyle {
  readonly style: Style
  readonly padding: CellPadding
  readonly gap: number
  readonly border: DesignBorder | null
}

export interface DesignResolveOptions {
  /** The scheme the page would paint; the TUI uses `dark`, which is also its terminal default. */
  readonly scheme: 'light' | 'dark'
  /** What the terminal speaks, from `detectColorDepth`; every color is snapped to it here, not at paint time. */
  readonly depth: ColorDepth
  /** A built-in theme (`default`, `warm`, `contrast`); `default` is graphite and cobalt. */
  readonly theme?: ThemeName
}

/** Spacing scale values are px strings; the terminal counts whole cells. */
const spacingCells = (step: SpacingStep): number => Math.round(Number.parseFloat(spacingTokens[step]) / cellSize)

const snap = (color: Rgb, depth: ColorDepth): Rgb | undefined => {
  switch (depth) {
    case 'none':
      return undefined
    case 'truecolor':
      return color
    case '256':
      return Colors.from256(Colors.to256(color))
    case '16':
      return Colors.from16(Colors.to16(color))
  }
}

const paint = (name: OpaqueSemanticColor, options: DesignResolveOptions): Rgb | undefined =>
  snap(Colors.rgb(semanticColors.themes[options.theme ?? 'default'][options.scheme][name]), options.depth)

/** Resolves a design style into the renderer's cell style and the layout quantities the TUI reads from it. */
export const resolveDesignStyle = (style: DesignStyle, options: DesignResolveOptions): ResolvedDesignStyle => {
  const fg = style.color === undefined ? undefined : paint(style.color, options)
  const bg = style.backgroundColor === undefined ? undefined : paint(style.backgroundColor, options)
  const borderOn = style.border !== undefined && style.border !== false
  const borderColor = borderOn ? paint(style.border, options) : undefined
  return {
    style: {
      fg,
      bg,
      bold: style.fontWeight === 'medium' || style.fontWeight === 'semibold' ? true : undefined,
      dim: style.dim === true ? true : undefined,
      italic: style.fontStyle === 'italic' ? true : undefined,
      underline: style.textDecoration === 'underline' ? true : undefined,
      inverse: style.inverse === true ? true : undefined,
    },
    padding: style.padding === undefined ? { x: 0, y: 0 } : { x: spacingCells(style.padding), y: spacingCells(style.padding) },
    gap: style.gap === undefined ? 0 : spacingCells(style.gap),
    border: borderOn ? { color: borderColor === undefined ? {} : { fg: borderColor } } : null,
  }
}
