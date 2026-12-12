import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Schedule, Schema, Stream } from 'effect'
import { ChatCatchUpInput, ChatThreadState, chatBridgeCatchUp, chatBridgeThread } from '../contracts.ts'

const Action = ChatCatchUpInput.fields.action
export const Message = UiSchema.TaggedEnum({
  Mounted: { thread: Schema.String },
  Loaded: { state: ChatThreadState },
  Choose: { action: Action },
  Decided: { through: Schema.String },
  Failed: { message: Schema.String },
})

export class Mount extends Command.Service<Mount>()('bridge-thread/Mount', { args: {}, success: Message }) {
  static readonly layer = this.toLayer(Effect.map(IslandParams, params => () => Effect.succeed(Message.Mounted({ thread: params.threadId ?? '' }))))
}

export class Decide extends Command.Service<Decide>()('bridge-thread/Decide', { args: ChatCatchUpInput.fields, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => input =>
        client.invoke(chatBridgeCatchUp, input).pipe(
          Effect.match({
            onFailure: error => Message.Failed({ message: describeError(error) }),
            onSuccess: () => Message.Decided({ through: input.through }),
          }),
        ),
    ),
  )
}

const Model = Schema.Struct({ thread: Schema.String, state: Schema.NullOr(ChatThreadState), busy: Schema.Boolean, error: Schema.String })
const styles = {
  card: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 1,
    paddingInline: 1.5,
    paddingBlock: 0.5,
    border: 'default',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontSize: 'sm',
  }),
  actions: css.class({ display: 'flex', gap: 0.5 }),
  button: css.class({
    minHeight: '32px',
    paddingInline: 1,
    border: 'default',
    borderRadius: 'sm',
    color: 'fg',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  run: css.class({ backgroundColor: 'bg-inverse', color: 'fg-inverse', _hover: { backgroundColor: 'fg-muted' } }),
}

const Def = Html.component({ name: 'ChatBridgeThreadCard', model: Model, message: Message, events: IslandEvents })
export const ThreadCardNoDeps = Def.make({
  init: $ => $.set({ thread: '', state: null, busy: false, error: '' }).run(Mount.make()),
  subscriptions: ({ model }) => [
    model.thread === ''
      ? false
      : Subscription.make('bridge-state', model.thread, thread =>
          Stream.unwrap(
            KernelClient.use(client =>
              Effect.succeed(Stream.fromEffectSchedule(client.invoke(chatBridgeThread, { thread }).pipe(Effect.result), Schedule.spaced('5 seconds'))),
            ),
          ).pipe(
            Stream.filterMap(value => value),
            Stream.map(state => Message.Loaded({ state })),
          ),
        ),
  ],
  update: {
    Mounted: ($, value) => $.evolve({ thread: value.thread }),
    Loaded: ($, value) => $.evolve({ state: value.state }),
    Choose: ($, value) => {
      const offer = $.model.state?.offer
      if ($.model.busy || offer === null || offer === undefined) return $.evolve({})
      return $.evolve({ busy: true, error: '' }).run(Decide.make({ thread: $.model.thread, through: offer.through, action: value.action }))
    },
    Decided: ($, value) => $.evolve({ busy: false, state: $.model.state?.offer?.through === value.through ? { pause: null, offer: null } : $.model.state }),
    Failed: ($, value) => $.evolve({ busy: false, error: value.message }),
  },
  view: (h, model) => {
    const pause = model.state?.pause
    if (pause != null)
      return h.div
        .class(styles.card)
        .attr('role', 'status')
        .attr('data-chat-bridge', 'paused')
        .children(`⏸ Discord answers paused by ${pause.pausedBy}${pause.until === null ? '' : ` until ${new Date(pause.until).toLocaleString()}`}`)
    const offer = model.state?.offer
    if (offer == null && model.error === '') return h.span.attr('hidden', '')
    return h.div
      .class(styles.card)
      .attr('data-chat-bridge', 'offer')
      .children(
        offer == null
          ? []
          : [
              h.span.attr('role', 'status').children(`${offer.count} Discord ${offer.count === 1 ? 'message' : 'messages'} to catch up on`),
              h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: Message.Choose({ action: 'run' }) })
                  .attr('data-chat-action', 'run')
                  .class(styles.button, styles.run)
                  .children('Run'),
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: Message.Choose({ action: 'dismiss' }) })
                  .attr('data-chat-action', 'dismiss')
                  .class(styles.button)
                  .children('Dismiss'),
              ),
            ],
        model.error === '' ? [] : h.span.attr('role', 'alert').children(model.error),
      )
  },
})

export default {
  component: ThreadCardNoDeps.pipe(Component.provide([Mount.layer, Decide.layer], { local: true })),
  events: IslandEvents,
} satisfies IslandModule
