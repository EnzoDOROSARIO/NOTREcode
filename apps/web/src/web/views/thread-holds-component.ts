import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { ArchiveHold, threadsArchiveHolds } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { inlineError, settingsNote, srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { ThreadHoldsFacts, threadHoldsChannels } from './thread-holds-facts.ts'

const ThreadHoldsProps = Schema.Struct({ panel: Schema.String })
const ThreadHoldsMessage = UiSchema.TaggedEnum({
  Received: { facts: ThreadHoldsFacts },
  SucceededLoadHolds: { holds: Schema.Array(ArchiveHold) },
  FailedLoadHolds: { message: Schema.String },
  ClickedClose: {},
})
const ThreadHoldsEvents = UiSchema.TaggedEnum({ RequestedClose: {} })
const ThreadHoldsModel = Schema.Struct({ facts: ThreadHoldsFacts, holds: Schema.NullOr(Schema.Array(ArchiveHold)), error: Schema.String })

const loadHolds = (threadId: string) =>
  Stream.fromEffect(
    KernelClient.use(client => client.invoke(threadsArchiveHolds, { thread: threadId })).pipe(
      Effect.map(answer => ThreadHoldsMessage.SucceededLoadHolds({ holds: answer.holds })),
      Effect.catch(error => Effect.succeed(ThreadHoldsMessage.FailedLoadHolds({ message: describeError(error) }))),
    ),
  )

const styles = {
  section: css.class({
    display: 'grid',
    gap: 1,
    marginTop: 1.5,
    paddingBlock: 1.75,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  title: css.class({ margin: 0, fontSize: 'base', fontWeight: 'semibold' }),
  close: css.class({
    width: '30px',
    minWidth: '30px',
    height: '30px',
    minHeight: '30px',
    padding: 0,
    phone: { width: '44px', minWidth: '44px', height: '44px', minHeight: '44px' },
  }),
  list: css.class({ display: 'grid', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  by: css.class({ margin: 0, fontWeight: 'medium' }),
  line: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
}

const ThreadHoldsDef = Html.component({
  name: 'ThreadHolds',
  props: ThreadHoldsProps,
  model: ThreadHoldsModel,
  message: ThreadHoldsMessage,
  events: ThreadHoldsEvents,
})
export const ThreadHolds = ThreadHoldsDef.make({
  init: $ => $.set({ facts: threadHoldsChannels.of($.props.panel).current(), holds: null, error: '' }),
  subscriptions: $ => [
    Subscription.make('facts', threadHoldsChannels.of($.props.panel).changes.pipe(Stream.map(facts => ThreadHoldsMessage.Received({ facts })))),
    $.model.facts.open && $.model.facts.threadId !== '' ? Subscription.make('holds', $.model.facts.threadId, loadHolds) : false,
  ],
  update: {
    Received: ($, { facts }) =>
      facts.threadId === $.model.facts.threadId && facts.open === $.model.facts.open ? $.evolve({ facts }) : $.set({ facts, holds: null, error: '' }),
    SucceededLoadHolds: ($, { holds }) => $.evolve({ holds, error: '' }),
    FailedLoadHolds: ($, { message }) => $.evolve({ holds: [], error: message }),
    ClickedClose: $ => $.emit(ThreadHoldsEvents.RequestedClose()),
  },
  view: (h, model) => {
    const id = (base: string) => (model.facts.scope === '' ? base : `${base}--${model.facts.scope}`)
    if (!model.facts.open) return h.section.attr('id', id('thread-holds')).attr('hidden', '')
    const body = () => {
      if (model.holds === null) return h.p.class(settingsNote).children('Reading holds…')
      if (model.error !== '')
        return h.p
          .attr('id', id('thread-holds-error'))
          .class(inlineError)
          .attr('role', 'alert')
          .children(`${model.error} Retry with page.thread.holds, or read them with mao threads holds.`)
      if (model.holds.length === 0)
        return h.p
          .class(settingsNote)
          .children('No plugin reports an archive hold. The sweep also weighs queued messages, threads.autoArchive and live runs on its own.')
      return h.ul
        .class(styles.list)
        .children(
          ...model.holds.map((hold, index) =>
            h.li
              .key(`${hold.by}-${index}`)
              .children(
                h.p.class(styles.by).children(hold.by),
                h.p.class(styles.line).children(hold.reason),
                h.p.class(styles.line).children(`→ ${hold.hint}`),
              ),
          ),
        )
    }
    return h.section
      .attr('id', id('thread-holds'))
      .class(styles.section)
      .attr('aria-labelledby', id('thread-holds-title'))
      .attr('data-holds', model.holds === null ? 'loading' : String(model.holds.length))
      .children(
        h.div.class(styles.head).children(
          h.h2.attr('id', id('thread-holds-title')).class(styles.title).children('Archive holds'),
          Button(h, { props: { type: 'button' }, onPress: ThreadHoldsMessage.ClickedClose() })
            .attr('id', id('thread-holds-close'))
            .class(`${buttonClasses.icon} ${styles.close}`)
            .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true'), h.span.class(srOnly).children('Close archive holds')),
        ),
        body(),
      )
  },
})
