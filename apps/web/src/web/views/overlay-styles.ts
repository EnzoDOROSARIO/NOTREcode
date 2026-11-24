import { css } from '../design/css.ts'

/** The picker and the command palette share one overlay shape: a fixed layer, a backdrop, grouped rows. */
export const overlayStyles = {
  layer: css.class({ position: 'fixed', inset: 0, zIndex: 40 }),
  backdrop: css.class({ position: 'absolute', inset: 0 }),
  dimmedBackdrop: css.class({ position: 'absolute', inset: 0, backgroundColor: 'backdrop' }),
  heading: css.class({
    marginTop: 1.25,
    marginInline: 1,
    $raw: { marginBottom: '3px' },
    color: 'fg-subtle',
    fontSize: '3xs',
    fontWeight: 'semibold',
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
  }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 'px' }),
  empty: css.class({ marginBlock: 1.25, marginInline: 1, color: 'fg-subtle', fontSize: 'sm' }),
}
