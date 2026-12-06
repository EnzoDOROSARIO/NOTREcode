import type { Html } from '@effect/ui/html'
import { iconMasks } from '@maocode/web-plugin/icons'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import type { ThemeCard } from './theme-cards.ts'
import { ThemePreviews } from './theme-preview.ts'

/**
 * One theme as a card of a picker (Settings › Appearance and the setup page's theme screen draw the same one): its
 * preview split light | dark like GitHub's and VS Code's pickers, so a theme made for one scheme reads as such, and its
 * name. A theme with a picture shows that picture still behind the preview's sidebar and lines (owner round 37: Koi
 * Mosaic and Koi Pond read the same as swatches; macOS's wallpaper picker and Raycast's theme store show the real thing),
 * and one that moves carries a small Animated mark.
 */
const styles = {
  grid: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(144px, 1fr))',
    gap: 1.5,
    margin: 0,
    paddingBlock: 1.5,
    phone: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    minHeight: '44px',
    padding: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    '&[aria-checked="true"]': { borderColor: 'fg', outlineWidth: '1px', outlineStyle: 'solid', outlineColor: 'fg' },
  }),
  preview: css.class({
    display: 'flex',
    height: '64px',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
  }),
  half: css.class({ position: 'relative', display: 'grid', gridTemplateColumns: '28% minmax(0, 1fr)', flex: '1 1 0px', minWidth: 0, overflow: 'hidden' }),
  scene: css.class({ position: 'absolute', inset: 0, display: 'block', overflow: 'hidden', pointerEvents: 'none' }),
  side: css.class({ position: 'relative', borderRightWidth: '1px', borderRightStyle: 'solid' }),
  body: css.class({ position: 'relative', display: 'flex', flexDirection: 'column', gap: 0.5, padding: 0.75 }),
  line: css.class({ height: '4px', borderRadius: 'xs' }),
  accent: css.class({ width: '20px', height: '8px', marginTop: 'auto', borderRadius: 'xs' }),
  name: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, overflowWrap: 'anywhere' }),
  glyph: css.class({ flex: 'none', width: '12px', height: '12px', color: 'fg-muted' }),
}

ThemePreviews.define()

/** One half of the preview: the scheme's picture (when it has one), its page, sidebar, two lines of text and the accent. */
const half = <M>(h: Html.H<M>, card: ThemeCard, scheme: 'light' | 'dark') => {
  const swatch = card[scheme]
  const scene = card.scenes[scheme]
  if (swatch === null) return []
  return h.span
    .class(styles.half)
    .attr('data-theme-preview', scheme)
    .style({ backgroundColor: swatch.bg })
    .children(
      scene === null
        ? []
        : h
            .el(ThemePreviews.tag)
            .attr('class', styles.scene)
            .attr('data-theme-scene', scene.name)
            .attr('module', scene.module)
            .attr('name', scene.name)
            .attr('scheme', scheme),
      // Over a picture the sidebar is the app's glass, so the picture shows through it as it does behind the conversation.
      h.span.class(styles.side).style({ backgroundColor: swatch.panel, borderRightColor: swatch.line, opacity: scene === null ? '1' : '0.72' }),
      h.span
        .class(styles.body)
        .children(
          h.span.class(styles.line).style({ backgroundColor: swatch.text, width: '80%' }),
          h.span.class(styles.line).style({ backgroundColor: swatch.muted, width: '55%' }),
          h.span.class(styles.accent).style({ backgroundColor: swatch.accent }),
        ),
    )
}

/** The mark beside the name: Animated for a picture that moves, a picture glyph for a still one, nothing otherwise. */
const mark = <M>(h: Html.H<M>, card: ThemeCard) => {
  if (card.animated)
    return h.span.class(classes(iconMasks.play, styles.glyph)).attr('data-theme-animated', '').attr('data-tip', 'Animated').attr('aria-label', 'Animated')
  if (card.picture)
    return h.span
      .class(classes(iconMasks.image, styles.glyph))
      .attr('data-tip', 'Draws a picture behind the conversation')
      .attr('aria-label', 'Draws a picture behind the conversation')
  return []
}

const card = <M>(h: Html.H<M>, options: { readonly card: ThemeCard; readonly chosen: boolean; readonly onPick: M }) =>
  h.button
    .key(options.card.id)
    .attr('type', 'button')
    .attr('role', 'radio')
    .attr('aria-checked', String(options.chosen))
    .attr('data-theme-name', options.card.id)
    .class(styles.card)
    .on('click', () => options.onPick)
    .children(
      h.span
        .class(styles.preview)
        .attr('aria-hidden', 'true')
        .children(half(h, options.card, 'light'), half(h, options.card, 'dark')),
      h.span.class(styles.name).children(options.card.title, mark(h, options.card)),
    )

export const ThemeCardView = { card, grid: styles.grid } as const
