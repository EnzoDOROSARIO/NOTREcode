import { css } from '@notrecode/design/css'

/** A card's tone: the inset stripe on its leading edge, the one mark of warning, accent, success or danger. */
export const cardTones = {
  neutral: css.class({}),
  warning: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--notre-color-warning)' } }),
  accent: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--notre-color-accent)' } }),
  success: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--notre-color-success)' } }),
  danger: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--notre-color-danger)' } }),
}
