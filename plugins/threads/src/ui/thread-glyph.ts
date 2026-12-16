import { css } from '@notrecode/design/css'

/**
 * The row's state glyph (DSH's): a still accent dot while a turn works, a half ring while it waits, a cross when it
 * failed, a check when done, an empty ring when idle. Its words stay for a screen reader.
 */
const style = css.class({
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  width: '14px',
  height: '14px',
  color: 'fg-subtle',
  lineHeight: 'none',
  // The mark is drawn, the words are the element's text: a screen reader reads them, the eye reads the mark.
  fontSize: 0,
  '&::before': { content: 'attr(data-mark)', fontSize: 'sm' },
  // A working turn shows a still accent dot (owner 2026-12-16: no spinner anywhere).
  '&[data-state="running"]::before, &[data-state="working"]::before': {
    content: '""',
    width: '7px',
    height: '7px',
    borderRadius: 'full',
    backgroundColor: 'accent',
  },
  '&[data-state="waiting"]': { color: 'warning-ink' },
  '&[data-state="failed"]': { color: 'danger-ink' },
})

/** Each state's mark and the words a screen reader reads for it. */
const marks = {
  failed: ['✕', 'The last turn failed'],
  working: ['◌', 'A turn is running'],
  waiting: ['◔', 'Waiting for you'],
  done: ['✓', 'Done'],
  idle: ['○', 'Idle'],
} as const

/** The thread state glyph the thread list and the header's breadcrumb share. */
export class ThreadGlyph {
  static readonly style = style
  static readonly marks = marks
}
