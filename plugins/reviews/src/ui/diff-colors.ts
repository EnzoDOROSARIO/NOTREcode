import { css } from '@notrecode/design/css'

/**
 * A diff's two tones, in one place: the Review panel's totals and the thread header's diff chip read the same change set,
 * so the added count is the positive diff ink in both and the removed count the negative one
 * (`tokens.ts`/`preset.ts`: `success-ink` and `danger-ink`, the tokens a diff line's marker uses). Neither view names a
 * colour of its own.
 */
export const diffColors = {
  added: css.class({ color: 'success-ink' }),
  removed: css.class({ color: 'danger-ink' }),
} as const
