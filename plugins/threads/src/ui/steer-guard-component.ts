import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Schema } from 'effect'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'

/**
 * The held steer of a shared composer (multiplayer M9, D18), drawn inline above the card: what another person did since
 * this page last sent, then the two answers. Linear's "changed while you were editing" bar, never a modal: the draft
 * stays in the field until the person answers. Queue is the safe default (D13), so it is the filled one. Loaded with the
 * first held steer, never with the page.
 */

const styles = {
  bar: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    marginBottom: 1,
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    fontSize: 'sm',
  }),
  words: css.class({ flex: '1 1 12rem', minWidth: 0, color: 'fg' }),
  actions: css.class({ display: 'flex', gap: 0.75 }),
}

const SteerGuardProps = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab. */
  scope: Schema.String,
  person: Schema.String,
  kind: Schema.Literals(['sent', 'edited']),
  at: Schema.Number,
  /** When the line was raised; `0` until the page's clock answered, and the line then names no age. */
  now: Schema.Number,
})

const SteerGuardMessage = UiSchema.TaggedEnum({ Anyway: {}, Queue: {} })

/** What the line asks the thread view to do: the steer it held, or the queue instead. */
const SteerGuardEvents = UiSchema.TaggedEnum({ Anyway: {}, Queue: {} })

const SteerGuardDef = Html.component({
  name: 'SteerGuard',
  props: SteerGuardProps,
  model: SteerGuardProps,
  message: SteerGuardMessage,
  events: SteerGuardEvents,
})

export const SteerGuard = SteerGuardDef.make({
  init: $ => $.set($.props),
  update: {
    Anyway: $ => $.emit(SteerGuardEvents.Anyway()),
    Queue: $ => $.emit(SteerGuardEvents.Queue()),
  },
  view: (h, guard) => {
    const id = (base: string) => (guard.scope === '' ? base : `${base}--${guard.scope}`)
    const when = guard.now === 0 ? '' : ` ${TextKit.age({ now: guard.now, at: guard.at, style: 'detail' })}`
    return h.div
      .attr('id', id('steer-guard'))
      .attr('role', 'group')
      .attr('aria-label', 'Steer the turn?')
      .attr('data-guard', guard.kind)
      .class(styles.bar)
      .children(
        h.span
          .class(styles.words)
          .attr('role', 'status')
          .children(`${guard.person} ${guard.kind === 'sent' ? 'sent' : 'changed the draft'}${when}`),
        h.span
          .class(styles.actions)
          .children(
            h.button
              .attr('type', 'button')
              .attr('id', id('steer-anyway'))
              .class(buttonClasses.secondarySm)
              .on('click', SteerGuardMessage.Anyway())
              .children('Steer anyway'),
            h.button
              .attr('type', 'button')
              .attr('id', id('steer-queue'))
              .class(buttonClasses.primarySm)
              .on('click', SteerGuardMessage.Queue())
              .children('Queue'),
          ),
      )
  },
})
