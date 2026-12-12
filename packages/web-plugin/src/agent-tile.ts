import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { classes } from './design.ts'
import { iconMasks, isMask } from './icons.ts'
import { Identity } from './identity.ts'

/**
 * An agent's identity tile (owner r-y3): the glyph an agent declares, else the first letter of its name, on the tone it
 * chose or the stable hash of its handle. The Agents panel and the composer's Agent menu draw the same tile, so one
 * profile wears one mark and one colour wherever it shows (DSH's agent directory, r51).
 */
const tile = css.class({
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '20px',
  height: '20px',
  paddingInline: 0.25,
  boxSizing: 'border-box',
  borderRadius: 'xs',
  fontSize: 'xs',
  fontWeight: 'semibold',
  lineHeight: 'none',
  whiteSpace: 'nowrap',
  userSelect: 'none',
})

const tileLarge = css.class({ minWidth: '28px', height: '28px', borderRadius: 'md', fontSize: 'base' })

const mark = css.class({ width: '14px', height: '14px' })

const markLarge = css.class({ width: '18px', height: '18px' })

/** The slot an agent paints with: its chosen tone, else the hash of its handle, the same colour on every surface. */
export const agentToneSlot = (agent: { readonly handle: string; readonly tone: number | null }): number => agent.tone ?? Identity.tone(agent.handle)

/** An agent's mark on its colour tile; decoration, so the name beside it is the label. */
export const agentTile = <M>(h: Html.H<M>, input: { readonly glyph: string; readonly name: string; readonly tone: number; readonly large?: boolean }) => {
  const glyph = isMask(input.glyph) ? input.glyph : ''
  const large = input.large === true
  return h.span
    .attr('aria-hidden', 'true')
    .attr('data-agent-glyph', glyph === '' ? 'letter' : glyph)
    .attr('data-agent-tone', String(input.tone))
    .class(classes(tile, large && tileLarge, Identity.tints[input.tone] ?? Identity.tints[0] ?? ''))
    .children(glyph === '' ? input.name.slice(0, 1).toUpperCase() : h.span.class(classes(iconMasks[glyph], large ? markLarge : mark)))
}
