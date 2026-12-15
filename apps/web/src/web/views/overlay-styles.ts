import { css } from '@notrecode/design/css'

/** The picker and the command palette share one overlay shape: a fixed layer, a backdrop, grouped rows. */
export const overlayStyles = {
  layer: css.class({ position: 'fixed', inset: 0, zIndex: 40 }),
  backdrop: css.class({ position: 'absolute', inset: 0 }),
  dimmedBackdrop: css.class({ position: 'absolute', inset: 0, backgroundColor: 'backdrop' }),
  heading: css.class({
    marginTop: 1.5,
    marginInline: 1,
    marginBottom: 0.5,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontWeight: 'medium',
  }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 'px' }),
  empty: css.class({ marginBlock: 1.25, marginInline: 1, color: 'fg-subtle', fontSize: 'sm' }),
}
