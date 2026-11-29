import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { cardTones } from '../ui/card-tones.ts'
import { RunControlFacts, runControlChannels } from './run-control-facts.ts'

/**
 * The run control's card as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.4): the approval a run is
 * parked on, with Reject and Approve, and the line a failed run leaves. The thread panel keeps the run's state and
 * publishes it on the tab's own channel (`run-control-facts.ts`); the card draws it and reports the answer chosen.
 */

const RunControlProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's run on. */
  panel: Schema.String,
})

export const RunControlMessage = UiSchema.TaggedEnum({
  Received: { facts: RunControlFacts },
  ClickedApprove: {},
  ClickedReject: {},
})

/** The answer the person chose: the thread panel sends it with the approval key it holds. */
export const RunControlEvents = UiSchema.TaggedEnum({ Approve: {}, Reject: {} })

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
  }),
  reason: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1, marginTop: 0.5 }),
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
  },
  view: (h, facts) => {
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const failure =
      facts.state === 'failed' && facts.reason !== '' ? [h.p.attr('id', id('run-reason')).class(inlineError).attr('role', 'alert').children(facts.reason)] : []
    const error = facts.error === '' ? [] : [h.p.attr('id', id('run-error')).class(inlineError).attr('role', 'alert').children(facts.error)]
    const pending = facts.pendingApproval
    if (pending === null)
      return h.div
        .attr('id', id('run-control'))
        .class(styles.runControl)
        .children(...failure, ...error)
    const answer = (label: string, style: string, buttonId: string, message: typeof RunControlMessage.Type) =>
      h.button
        .attr('type', 'button')
        .attr('id', id(buttonId))
        .disabled(facts.answering)
        .attr('aria-busy', facts.answering ? 'true' : undefined)
        .class(style)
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
              .children(...(facts.call === null ? ['Allow this tool call?'] : ['Allow ', h.strong.children(facts.call.tool), '?'])),
            ...(facts.call === null || facts.call.summary === ''
              ? []
              : [h.code.attr('id', id('approval-args')).class(styles.args).children(facts.call.summary)]),
            h.p.attr('id', id('approval-reason')).class(styles.reason).children(pending.reason),
            h.div
              .class(classes(styles.actions, phoneTargets))
              .children(
                answer('Reject', buttonClasses.secondarySm, 'reject', RunControlMessage.ClickedReject()),
                answer('Approve', buttonClasses.primarySm, 'approve', RunControlMessage.ClickedApprove()),
              ),
          ),
        ...error,
      )
  },
})
