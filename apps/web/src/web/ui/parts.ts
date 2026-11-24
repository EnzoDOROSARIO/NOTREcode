import type { Html, HtmlBuilder } from 'foldkit/html'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'

/**
 * The presentational primitives (DESIGN.md, "Components"): class strings plus small view helpers that take the
 * view's `HtmlBuilder`, so they work inside any Bundle without a Message of their own. Behavior (dialogs, tabs,
 * buttons, menus) stays with Foldkit Plus; these only draw.
 */

const kbdStyle = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '20px',
  height: '20px',
  paddingInline: 0.5,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border-strong',
  borderBottomWidth: '2px',
  borderRadius: 'xs',
  backgroundColor: 'bg-muted',
  color: 'fg-muted',
  fontFamily: 'mono',
  fontSize: 'xs',
  lineHeight: 'none',
  boxSizing: 'border-box',
})

const kbdRow = css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.25 })

/** Keycaps: the signature detail. `kbd(['⌘', 'K'], h)`. */
const kbd = <Message>(keys: ReadonlyArray<string>, h: HtmlBuilder<Message>): Html =>
  h.span(
    [h.Class(kbdRow)],
    keys.map(key => h.kbd([h.Class(kbdStyle)], [key])),
  )

const badgeBase = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 0.5,
  height: '20px',
  paddingInline: 0.75,
  borderRadius: 'sm',
  fontSize: 'xs',
  fontWeight: 'medium',
  lineHeight: 'none',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
} as const

const badgeTones = {
  neutral: css.class(badgeBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
  accent: css.class(badgeBase, { backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  success: css.class(badgeBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  warning: css.class(badgeBase, { backgroundColor: 'warning-subtle', color: 'warning-ink' }),
  danger: css.class(badgeBase, { backgroundColor: 'danger-subtle', color: 'danger-ink' }),
}

type Tone = keyof typeof badgeTones

const badge = <Message>(text: string, tone: Tone, h: HtmlBuilder<Message>): Html => h.span([h.Class(badgeTones[tone])], [text])

const dotBase = { display: 'inline-block', flex: 'none', width: '8px', height: '8px', borderRadius: 'round' } as const

/** The status dot: the one place status color shows in a row. Only `live` moves. */
const dots = {
  neutral: css.class(dotBase, { backgroundColor: 'fg-subtle' }),
  accent: css.class(dotBase, { backgroundColor: 'accent' }),
  success: css.class(dotBase, { backgroundColor: 'success' }),
  warning: css.class(dotBase, { backgroundColor: 'warning' }),
  danger: css.class(dotBase, { backgroundColor: 'danger' }),
  live: css.class(dotBase, { backgroundColor: 'accent', animation: 'pulse 1.4s ease-in-out infinite' }),
}

const card = css.class({
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 1.5,
  padding: 2,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'lg',
  backgroundColor: 'bg-raised',
  boxShadow: 'raised',
  phone: { padding: 1.5 },
})

/** A card that asks for something carries its status as a 2 px inner stripe at the start. */
const cardTones = {
  neutral: css.class({}),
  warning: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-warning)' } }),
  accent: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-accent)' } }),
  success: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-success)' } }),
  danger: css.class({ $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-danger)' } }),
}

const cardTitle = css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', lineHeight: 'snug', color: 'fg' })
const cardMeta = css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted' })
const cardActions = css.class({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 1 })

const controlBase = {
  boxSizing: 'border-box',
  width: '100%',
  minHeight: '32px',
  paddingBlock: 0.75,
  paddingInline: 1.25,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border-strong',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  lineHeight: 'tight',
  transitionProperty: 'border-color, background-color',
  transitionDuration: 'fast',
  transitionTimingFunction: 'hover',
  _placeholder: { color: 'fg-subtle' },
  _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '0', borderColor: 'accent' },
  _disabled: { opacity: 0.5, cursor: 'not-allowed' },
  '&[aria-invalid="true"]': { borderColor: 'danger' },
  phone: { minHeight: '44px' },
} as const

const input = css.class(controlBase)
const select = css.class(controlBase, { width: 'auto', paddingRight: 3, cursor: 'pointer' })
const textarea = css.class(controlBase, { minHeight: '72px', resize: 'vertical', fontFamily: 'mono', fontSize: 'sm' })

const fieldStyle = css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 })
const labelStyle = css.class({ fontSize: 'sm', fontWeight: 'medium', color: 'fg' })
const fieldError = css.class({ margin: 0, fontSize: 'sm', color: 'danger-ink' })
const fieldHint = css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted' })

/** A labelled control with its error under it; the error, when there is one, says how to fix the value. */
const field = <Message>(
  options: { readonly id: string; readonly label: string; readonly control: Html; readonly error?: string; readonly hint?: string },
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class(fieldStyle)],
    [
      h.label([h.For(options.id), h.Class(labelStyle)], [options.label]),
      options.control,
      ...(options.hint === undefined ? [] : [h.p([h.Class(fieldHint)], [options.hint])]),
      ...(options.error === undefined ? [] : [h.p([h.Id(`${options.id}-error`), h.Class(fieldError), h.Role('alert')], [options.error])]),
    ],
  )

const listRow = css.class({
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  minHeight: '32px',
  paddingInline: 1,
  borderRadius: 'md',
  color: 'fg-muted',
  fontSize: 'md',
  textDecoration: 'none',
  cursor: 'pointer',
  transitionProperty: 'background-color, color',
  transitionDuration: 'fast',
  transitionTimingFunction: 'hover',
  _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  '&[aria-current="true"], &[aria-selected="true"]': { backgroundColor: 'bg-active', color: 'fg' },
  _focusVisible: { outlineOffset: '-2px' },
  phone: { minHeight: '44px' },
})

const stateBox = css.class({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 1,
  paddingBlock: 3,
  paddingInline: 2,
  borderWidth: '1px',
  borderStyle: 'dashed',
  borderColor: 'border-strong',
  borderRadius: 'lg',
})
const stateTitle = css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg' })
const stateText = css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted', maxWidth: '60ch' })

/** Nothing here yet: one title, one line, at most one action. */
const emptyState = <Message>(
  options: { readonly id?: string; readonly title: string; readonly text?: string; readonly action?: Html },
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [...(options.id === undefined ? [] : [h.Id(options.id)]), h.Class(stateBox)],
    [
      h.p([h.Class(stateTitle)], [options.title]),
      ...(options.text === undefined ? [] : [h.p([h.Class(stateText)], [options.text])]),
      ...(options.action === undefined ? [] : [options.action]),
    ],
  )

const errorBox = css.class({
  display: 'flex',
  flexDirection: 'column',
  gap: 0.5,
  paddingBlock: 1.25,
  paddingInline: 1.5,
  borderRadius: 'md',
  backgroundColor: 'danger-subtle',
  color: 'danger-ink',
  fontSize: 'sm',
})
const errorRecovery = css.class({ margin: 0, color: 'fg' })

/** An error with its recovery path (AGENTS.md: never a dead end). */
const errorNotice = <Message>(options: { readonly message: string; readonly recovery?: string; readonly action?: Html }, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class(errorBox), h.Role('alert')],
    [
      h.span([], [options.message]),
      ...(options.recovery === undefined ? [] : [h.p([h.Class(errorRecovery)], [options.recovery])]),
      ...(options.action === undefined ? [] : [options.action]),
    ],
  )

const skeletonBar = css.class({
  height: '12px',
  borderRadius: 'xs',
  backgroundColor: 'bg-muted',
  animation: 'pulse 1.6s ease-in-out infinite',
})
const skeletonWidths = [css.class({ width: '72%' }), css.class({ width: '54%' }), css.class({ width: '63%' })]
const skeletonStack = css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingBlock: 1 })

/** Loading is the shape of what is coming, not a spinner. */
const loadingRows = <Message>(rows: number, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class(skeletonStack), h.AriaBusy(true), h.AriaLabel('Loading')],
    Array.from({ length: rows }, (_, index) => h.div([h.Class(classes(skeletonBar, skeletonWidths[index % skeletonWidths.length] ?? ''))], [])),
  )

const sectionTitle = css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg-muted' })
const viewTitle = css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', lineHeight: 'snug', color: 'fg' })
const meta = css.class({ color: 'fg-subtle', fontSize: 'xs', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums' })

/** The primitives as one namespace: `Ui.card`, `Ui.cardTones.warning`, `Ui.kbd(['⌘', 'K'], h)`. */
export const Ui = {
  kbd,
  badgeTones,
  badge,
  dots,
  card,
  cardTones,
  cardTitle,
  cardMeta,
  cardActions,
  input,
  select,
  textarea,
  field,
  listRow,
  emptyState,
  errorNotice,
  loadingRows,
  sectionTitle,
  viewTitle,
  meta,
}

export type { Tone }
