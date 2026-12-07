/**
 * How tall a control really is to a thumb. The process list keeps DSH's 24 px lines on a phone (owner round 52) and
 * draws its 44 px target as a transparent `::after` box over the line, so a control's drawn box is not its target: the
 * hit box reaches past it, 10 px above and below. Both browser checks read a control the way a finger does, through
 * this one formula — `redesign.system.test.ts` while it walks every view, `timeline-density.system.test.ts` while it
 * measures the process list's pitch.
 */
export interface HitBox {
  /** The `::after` pseudo-element's `content`, `none` when the control draws no hit box. */
  readonly content: string
  readonly top: string
  readonly bottom: string
}

/** How far the `::after` hit box reaches past the drawn box, on each side; 0 when there is none or it is not in px. */
export const hitReach = (after: HitBox): number => {
  if (after.content === 'none' || after.content === 'normal') return 0
  const top = Number.parseFloat(after.top)
  const bottom = Number.parseFloat(after.bottom)
  return Number.isFinite(top) && Number.isFinite(bottom) ? -(top + bottom) : 0
}

/** A control's real tappable height: what it draws, plus what its `::after` hit box adds. */
export const tappableHeight = (drawn: number, after: HitBox): number => drawn + hitReach(after)
