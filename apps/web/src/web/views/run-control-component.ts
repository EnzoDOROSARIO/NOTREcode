import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes, inlineError } from '../design/common.ts'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { cardTones } from '../ui/card-tones.ts'
import { RunControlFacts, runControlChannels } from './run-control-facts.ts'

/**
 * The run control's card as an Effect UI component (`plans/30-effect-ui.md`, 3b.4): the approval a run is
 * parked on, with Reject and Approve, and the line a failed run leaves. The thread panel keeps the run's state and
 * publishes it on the tab's own channel (`run-control-facts.ts`); the card draws it and reports the answer chosen.
 */

const RunControlProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's run on. */
  panel: Schema.String,
})

/** The words before the name: a lost race says so, everyone else reads the receipt. */
const decidedWords = {
  approve: { race: 'Already approved', receipt: 'Approved' },
  reject: { race: 'Already rejected', receipt: 'Rejected' },
} as const

export const RunControlMessage = UiSchema.TaggedEnum({
  Received: { facts: RunControlFacts },
  ClickedApprove: {},
  ClickedReject: {},
  ClickedRetry: {},
})

/** The answer the person chose (the thread panel sends it with the approval key it holds), or Retry on a failed run. */
export const RunControlEvents = UiSchema.TaggedEnum({ Approve: {}, Reject: {}, Retry: {} })

/**
 * The row that holds the two answers, and what each answer carries. Exported as declarations, not as class strings, so
 * `test/run-control-phone.effect.test.ts` compiles the same atoms and reads the rules a phone gets: the extractor folds
 * a `css.class` call whose argument is a constant of this module, so these are the rules the page ships, not a copy.
 */
export const answersRow = {
  display: 'flex',
  flexDirection: 'row',
  justifyContent: 'flex-end',
  gap: 1,
  marginTop: 0.5,
  // On a phone the two answers stand one over the other, each the width of the card: a thumb reaching across a row of
  // two small buttons hits the wrong one, and the wrong one here approves a write. The order stays Reject then
  // Approve, so what the keyboard walks is what the eye sees.
  phone: { flexDirection: 'column' },
} as const
/** The phone seat of one answer: the shared button recipe lifts every size to 44 px, and the finger needs it here too. */
export const answerSeat = { phone: { minHeight: '44px', minWidth: '44px', width: '100%' } } as const

const styles = {
  // A failed run's line is the last thing above the composer: it keeps its own row and its own space under it, so it
  // cannot read as colliding with the composer's plan-mode bar (QA 2026-11-28 item 4).
  runControl: css.class({ marginTop: 1.5, marginBottom: 1.5, _empty: { display: 'none' }, phone: { marginBottom: 2 } }),
  approval: css.class({
    display: 'grid',
    gap: 1,
    paddingBlock: 1.75,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  title: css.class({ margin: 0, fontWeight: 'medium' }),
  args: css.class({
    justifySelf: 'start',
    maxWidth: '100%',
    paddingBlock: 0.25,
    paddingInline: 1,
    borderRadius: 'sm',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
    // The summary keeps the tool's own lines, so a command with arguments on several lines reads as it was written.
    whiteSpace: 'pre-wrap',
  }),
  argsMore: css.class({ justifySelf: 'start', maxWidth: '100%' }),
  argsToggle: css.class({ color: 'fg-muted', cursor: 'pointer', fontSize: 'sm' }),
  reason: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  // A working directory is one long word: it wraps anywhere rather than widen a 390 px card.
  where: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  target: css.class({ display: 'block', fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  // DSH and Linear put the way out next to the failure: the line, then Retry at its end, on its first line.
  failure: css.class({ display: 'flex', alignItems: 'baseline', gap: 1.5, phone: { flexDirection: 'column', alignItems: 'stretch' } }),
  failureText: css.class({ flex: '1', minWidth: 0 }),
  actions: css.class(answersRow),
  answer: css.class(answerSeat),
  // The answer a lost race leaves where the buttons were (Slack replaces approval buttons with "Approved by @x"): the
  // action row's height and alignment, the muted tone, no new colour.
  decided: css.class({
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'center',
    minHeight: '2rem',
    marginTop: 0.5,
    color: 'fg-muted',
    fontSize: 'sm',
  }),
}

const RunControlDef = Html.component({
  name: 'RunControl',
  props: RunControlProps,
  model: RunControlFacts,
  message: RunControlMessage,
  events: RunControlEvents,
})

export const RunControl = RunControlDef.make({
  init: $ => $.set(runControlChannels.of($.props.panel).current()),
  subscriptions: $ => [
    Subscription.make('facts', runControlChannels.of($.props.panel).changes.pipe(Stream.map(facts => RunControlMessage.Received({ facts })))),
  ],
  update: {
    Received: ($, { facts }) => $.set(facts),
    ClickedApprove: $ => ($.model.pendingApproval === null || $.model.answering ? $ : $.emit(RunControlEvents.Approve())),
    ClickedReject: $ => ($.model.pendingApproval === null || $.model.answering ? $ : $.emit(RunControlEvents.Reject())),
    ClickedRetry: $ => ($.model.state !== 'failed' || $.model.answering ? $ : $.emit(RunControlEvents.Retry())),
  },
  view: (h, facts) => {
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const failure =
      facts.state === 'failed' && facts.reason !== ''
        ? [
            h.div
              .attr('id', id('run-failure'))
              .class(styles.failure)
              .children(
                h.p.attr('id', id('run-reason')).class(classes(inlineError, styles.failureText)).attr('role', 'alert').children(facts.reason),
                h.button
                  .attr('type', 'button')
                  .attr('id', id('retry'))
                  .disabled(facts.answering)
                  .attr('aria-busy', facts.answering ? 'true' : undefined)
                  .class(`${buttonClasses.secondarySm} ${styles.answer}`)
                  .on('click', RunControlMessage.ClickedRetry())
                  .children('Retry'),
              ),
          ]
        : []
    const error = facts.error === '' ? [] : [h.p.attr('id', id('run-error')).class(inlineError).attr('role', 'alert').children(facts.error)]
    const decided =
      facts.decided === null
        ? []
        : [
            h.p
              .attr('id', id('run-decided'))
              .class(styles.decided)
              .attr('role', 'status')
              .children(`${decidedWords[facts.decided.kind][facts.decided.race ? 'race' : 'receipt']} by ${facts.decided.name}`),
          ]
    const pending = facts.pendingApproval
    if (pending === null)
      return h.div
        .attr('id', id('run-control'))
        .class(styles.runControl)
        .children(...decided, ...failure, ...error)
    // The tool's arguments, folded: three lines are enough to recognise the call, and a long one (a script, a diff)
    // keeps the rest behind one disclosure instead of pushing the two answers off the card.
    const lines = facts.call === null ? [] : facts.call.summary.split('\n')
    const shown = lines.slice(0, 3).join('\n')
    const hidden = lines.slice(3)
    // D22: arguments may hold a secret, and only a decider needs them; the redaction reads like every other one. A page
    // that joined after the call was asked has no summary, yet the wait's request says arguments exist.
    const hasArgs = (facts.call !== null && facts.call.summary !== '') || pending.request !== undefined
    const argsOf = () => {
      if (!hasArgs) return []
      if (!facts.mayDecide)
        return [
          h.code.attr('id', id('approval-args')).class(styles.args).children('[redacted:arguments]'),
          h.p.attr('id', id('approval-args-hidden')).class(styles.reason).children('Arguments hidden — you can’t approve this'),
        ]
      if (facts.call === null || facts.call.summary === '') return []
      return [
        h.code.attr('id', id('approval-args')).class(styles.args).children(shown),
        ...(hidden.length === 0
          ? []
          : [
              h.details
                .attr('id', id('approval-args-more'))
                .class(styles.argsMore)
                .children(
                  h.summary.class(styles.argsToggle).children(`Show ${hidden.length} more ${hidden.length === 1 ? 'line' : 'lines'}`),
                  h.code.class(styles.args).children(hidden.join('\n')),
                ),
            ]),
      ]
    }
    const args = argsOf()
    // Who asks and where the call runs (multiplayer M6, §8.8): what a decider checks before the arguments.
    const tool = facts.call?.tool ?? pending.request?.tool
    const whereText = pending.request === undefined ? '' : [pending.request.agent, pending.request.cwd].filter(part => part !== null).join(' · ')
    const where = whereText === '' ? [] : [h.p.attr('id', id('approval-where')).class(styles.where).children(whereText)]
    // The command or the file the call acts on, as Claude Code's prompt leads with it; only a decider reads it (D24).
    const targetText = facts.mayDecide ? (facts.call?.target ?? '') : ''
    const target = targetText === '' ? [] : [h.code.attr('id', id('approval-target')).class(styles.target).children(targetText)]
    const answer = (label: string, style: string, buttonId: string, message: typeof RunControlMessage.Type) =>
      h.button
        .attr('type', 'button')
        .attr('id', id(buttonId))
        .disabled(facts.answering)
        .attr('aria-busy', facts.answering ? 'true' : undefined)
        .class(`${style} ${styles.answer}`)
        .on('click', message)
        .children(label)
    return h.div
      .attr('id', id('run-control'))
      .class(styles.runControl)
      .children(
        h.div
          .attr('id', id('approval'))
          .class(classes(styles.approval, cardTones.warning))
          .attr('role', 'group')
          .attr('aria-labelledby', id('approval-title'))
          .children(
            h.p
              .attr('id', id('approval-title'))
              .class(styles.title)
              .children(...(tool === undefined ? ['Allow this tool call?'] : ['Allow ', h.strong.children(tool), '?'])),
            ...where,
            ...target,
            ...args,
            h.p.attr('id', id('approval-reason')).class(styles.reason).children(pending.reason),
            facts.mayDecide
              ? h.div
                  .class(styles.actions)
                  .attr('id', id('approval-actions'))
                  .children(
                    answer('Reject', buttonClasses.secondarySm, 'reject', RunControlMessage.ClickedReject()),
                    answer('Approve', buttonClasses.primarySm, 'approve', RunControlMessage.ClickedApprove()),
                  )
              : h.p.attr('id', id('approval-waiting')).class(styles.decided).attr('role', 'status').children('Waiting for approval'),
          ),
        ...error,
      )
  },
})
