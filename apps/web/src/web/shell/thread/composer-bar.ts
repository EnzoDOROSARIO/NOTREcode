import type { Html } from '@effect/ui/html'
import { classes, phoneTargets, srOnly } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { scopedId } from '../../id-scope.ts'
import { iconMasks } from '../../icons.ts'
import { maxPending } from '../../views/attachments.ts'
import { ThreadViewMessage, type ThreadViewModel } from './thread-view-part.ts'

/**
 * The composer card's own controls (DSH's control row): `+` at the start, the send seat at the end. Each is a binding to
 * a thread view message the page's commands send too (`page.composer.pickfiles`, `page.composer.send`,
 * `page.composer.sendnow`, `page.run.interrupt`), drawn from the thread view's Model, so the row holds no state.
 */

/** One round 32 px control (44 on a phone or touch), its own box: no shared button class decides its radius. */
const roundBase = {
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  boxSizing: 'border-box',
  width: '32px',
  height: '32px',
  padding: 0,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'transparent',
  borderRadius: 'full',
  backgroundColor: 'transparent',
  color: 'fg-muted',
  cursor: 'pointer',
  transitionProperty: 'background-color, color, border-color, transform',
  transitionDuration: 'fast',
  transitionTimingFunction: 'out',
  _active: { transform: 'scale(0.96)' },
  _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
  '&:disabled': { cursor: 'default', transform: 'none' },
  phone: { width: '44px', height: '44px' },
  touch: { width: '44px', height: '44px' },
} as const

const styles = {
  seat: css.class({ display: 'inline-flex', flex: 'none' }),
  plus: css.class(roundBase, { _hover: { backgroundColor: 'bg-hover', color: 'fg' }, '&:disabled': { opacity: 0.5 } }),
  ghost: css.class(roundBase, { borderColor: 'border-strong', color: 'fg', _hover: { backgroundColor: 'bg-hover' }, '&:disabled': { opacity: 0.5 } }),
  send: css.class(roundBase, {
    backgroundColor: 'fg',
    color: 'bg',
    _hover: { backgroundColor: 'fg-muted' },
    '&:disabled': { backgroundColor: 'bg-active', color: 'fg-subtle' },
  }),
}

interface ButtonSpec {
  readonly id: string
  readonly label: string
  readonly icon: string
  readonly tone: string
  readonly disabled: boolean
  readonly message: ThreadViewMessage
}

const iconButton = <M>(h: Html.H<M>, spec: ButtonSpec, wrap: (message: ThreadViewMessage) => M) =>
  h.button
    .attr('id', scopedId(spec.id))
    .attr('type', 'button')
    .attr('aria-label', spec.label)
    .attr('title', spec.label)
    .class(classes(spec.tone, phoneTargets))
    .disabled(spec.disabled)
    .on('click', wrap(spec.message))
    .children(h.span.class(spec.icon).attr('aria-hidden', 'true'), h.span.class(srOnly).children(spec.label))

/** `+`: the file picker, while the thread can take more files. */
const attach = <M>(h: Html.H<M>, model: ThreadViewModel, wrap: (message: ThreadViewMessage) => M) =>
  iconButton(
    h,
    {
      id: 'attach',
      label: 'Attach files',
      icon: iconMasks.plus,
      tone: styles.plus,
      disabled: model.busy || model.pending.length >= maxPending,
      message: ThreadViewMessage.PickFiles(),
    },
    wrap,
  )

/**
 * One seat at the row's end, whatever the run is doing: Send while idle, Stop on a busy empty draft, Steer once a busy
 * draft holds text, with Stop and "send now" beside it. The seat never moves, so the hand that pressed Send finds Stop in
 * the same place.
 */
const send = <M>(h: Html.H<M>, model: ThreadViewModel, wrap: (message: ThreadViewMessage) => M) => {
  const empty = model.draft.trim() === ''
  const noRun = model.runId === ''
  const stop: ButtonSpec = { id: 'interrupt', label: 'Stop', icon: iconMasks.stop, tone: styles.ghost, disabled: noRun, message: ThreadViewMessage.Interrupt() }
  // The one right seat (W10): a real box whose right edge never moves, holding the control the draft asks for now.
  const seat = (spec: ButtonSpec) =>
    h.span
      .class(styles.seat)
      .attr('data-part', 'composer-seat')
      .children(iconButton(h, spec, wrap))
  if (!model.busy)
    return [
      seat({
        id: 'send',
        label: 'Send',
        icon: iconMasks.send,
        tone: styles.send,
        disabled: empty && model.pending.length === 0,
        message: ThreadViewMessage.Submitted({}),
      }),
    ]
  if (empty) return [seat(stop)]
  return [
    iconButton(h, stop, wrap),
    iconButton(
      h,
      {
        id: 'steer-now',
        label: 'Interrupt and send now (⌘/Ctrl+Enter)',
        icon: iconMasks.now,
        tone: styles.ghost,
        disabled: noRun,
        message: ThreadViewMessage.SubmittedNow(),
      },
      wrap,
    ),
    iconButton(
      h,
      {
        id: 'queue',
        label: 'Queue for after this turn (Alt+Enter)',
        icon: iconMasks.clock,
        tone: styles.ghost,
        disabled: model.threadId === '',
        message: ThreadViewMessage.SubmittedQueue(),
      },
      wrap,
    ),
    seat({
      id: 'send',
      label: 'Steer at the next step (Enter)',
      icon: iconMasks.steer,
      tone: styles.send,
      disabled: noRun,
      message: ThreadViewMessage.Submitted({}),
    }),
  ]
}

export const ComposerBar = { attach, send }
