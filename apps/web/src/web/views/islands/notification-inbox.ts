import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { inboxAct, InboxActions, InboxItem, inboxList, inboxWatch } from '@maocode/inbox/contracts'
import { Effect, Schema, Stream } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

const Message = UiSchema.TaggedEnum({
  Changed: {},
  Loaded: { items: Schema.Array(InboxItem) },
  LoadFailed: { message: Schema.String },
  Chose: { item: Schema.String, action: Schema.String },
  Decided: { notice: Schema.String },
  Refused: { message: Schema.String },
})

class Load extends Command.Service<Load>()('notification-inbox/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        client.invoke(inboxList, { limit: 50 }).pipe(
          Effect.match({
            onSuccess: result => Message.Loaded({ items: result.items }),
            onFailure: error => Message.LoadFailed({ message: describeError(error) }),
          }),
        ),
    ),
  )
}

class Decide extends Command.Service<Decide>()('notification-inbox/Decide', {
  args: { id: Schema.String, eventId: Schema.String, action: Schema.String, notice: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => input =>
        client.invoke(inboxAct, { id: input.id, eventId: input.eventId, action: input.action }).pipe(
          Effect.match({
            onSuccess: () => Message.Decided({ notice: input.notice }),
            onFailure: error => Message.Refused({ message: describeError(error) }),
          }),
        ),
    ),
  )
}

const styles = {
  list: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gap: 1,
    paddingBlock: 1.25,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    overflowWrap: 'anywhere',
  }),
  body: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  touch: css.class({ phone: { minHeight: '44px', minWidth: '44px' } }),
}

/**
 * What the row says to the person holding its buttons: the body carries the terminal's fallback for the same decision,
 * a backticked command, which belongs to the log and the CLI, not beside the Approve and Deny buttons they replace
 * (QA 2026-11-28 item 6). A row with no one-click action keeps its body as written: there, the command is the way to
 * decide it.
 */
const bodyFor = (item: InboxItem, actions: ReadonlyArray<unknown>): string =>
  actions.length === 0
    ? item.body
    : item.body
        .split(/(?<=\.)\s+/u)
        .filter(sentence => !sentence.includes('`'))
        .join(' ')

const Definition = Html.component({
  name: 'NotificationInbox',
  model: Schema.Struct({ items: Schema.Array(InboxItem), busy: Schema.Boolean, loaded: Schema.Boolean, notice: Schema.String, error: Schema.String }),
  message: Message,
  events: IslandEvents,
})

export const NotificationInbox = Definition.make({
  init: $ => $.set({ items: [], busy: false, loaded: false, notice: '', error: '' }).run(Load.make()),
  update: {
    Changed: $ => $.run(Load.make()),
    Loaded: ($, { items }) => $.evolve({ items, loaded: true }),
    LoadFailed: ($, { message }) => $.evolve({ loaded: true, error: message }),
    Chose: ($, { item, action }) => {
      if ($.model.busy) return $.evolve({})
      const selected = $.model.items.find(candidate => candidate.id === item)
      const call = selected === undefined ? undefined : InboxActions.call(selected, action, Date.now())
      if (call === undefined) return $.run(Load.make())
      const notice = action === 'approve' ? 'Approved.' : action === 'deny' ? 'Denied.' : 'Action complete.'
      return $.evolve({ busy: true, notice: '', error: '' }).run(Decide.make({ ...call, notice }))
    },
    Decided: ($, { notice }) => $.evolve({ notice, busy: false }).run(Load.make()),
    Refused: ($, { message }) => $.evolve({ error: message, busy: false }).run(Load.make()),
  },
  subscriptions: () => [
    Subscription.make('notification-inbox', 'unread', () =>
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(inboxWatch, { status: 'unread' })))).pipe(
        Stream.map(() => Message.Changed()),
        Stream.catch(error => Stream.succeed(Message.LoadFailed({ message: describeError(error) }))),
      ),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'notification-inbox')
      .class(settingsPanel)
      .children(
        h.h2.class(settingsNote).children('Notifications'),
        model.notice === '' ? [] : h.p.attr('role', 'status').class(settingsNote).children(model.notice),
        model.error === '' ? [] : h.p.attr('role', 'alert').class(inlineError).children(model.error),
        !model.loaded ? h.p.class(styles.body).children('Loading…') : [],
        model.loaded && model.items.length === 0 && model.error === '' ? h.p.class(styles.body).children('No unread notifications.') : [],
        h.ul.class(styles.list).children(
          model.items.map(item => {
            const actions = InboxActions.oneClick(item, Date.now())
            return h.li
              .key(item.id)
              .class(styles.row)
              .children(
                h.strong.children(item.title),
                h.p.class(styles.body).children(bodyFor(item, actions)),
                actions.length === 0
                  ? []
                  : h.div.class(styles.actions).children(
                      actions.map(action =>
                        Button(h, {
                          props: { type: 'button', disabled: model.busy },
                          onPress: Message.Chose({ item: item.id, action: action.id }),
                        })
                          .key(action.id)
                          .class(action.style === 'danger' ? buttonClasses.danger : buttonClasses.primarySm)
                          .class(styles.touch)
                          .children(action.label),
                      ),
                    ),
              )
          }),
        ),
      ),
}).pipe(Component.provide(Load.layer), Component.provide(Decide.layer))

export const NotificationInboxEvents = IslandEvents
