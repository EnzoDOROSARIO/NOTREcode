import { css } from '@maocode/design/css'

/**
 * Styles more than one view draws with, as compiled class strings: the extractor folds a `css.class` call only when
 * its arguments are literals or constants of the same module, so shared styles cross modules as classes, not objects.
 * Anything one view owns stays next to that view.
 */
export const srOnly = css.class({
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
})

export const inlineError = css.class({ marginTop: 0, marginInline: 0, marginBottom: 1, color: 'danger-ink', fontSize: 'sm' })

/** One line that ends in an ellipsis instead of wrapping. */
export const truncate = css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

/** The element and every control inside grow to a 44 px touch target on a phone (DESIGN.md, "Phone"). */
export const phoneTargets = css.class({
  phone: {
    '&:is(button, select), & :is(button, select), & input:not([type="checkbox"], [type="radio"], [type="hidden"])': { minWidth: '44px', minHeight: '44px' },
  },
})

/** The tabs of the Settings dialog: Plugins and Usage. */
export const settingsPanel = css.class({ display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 1 })

export const settingsNote = css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' })

/** Joins class strings; a `false` entry is a style that does not apply. Joined classes must not set the same property. */
export const classes = (...names: ReadonlyArray<string | false>): string => names.filter(name => name !== false).join(' ')
