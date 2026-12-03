import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { describeError } from '@maocode/web-plugin/errors'
import { SelectField } from '@maocode/web-plugin/select-field'
import { threadsList } from '@maocode/threads/contracts'
import { Effect, Schema } from 'effect'
import { SubscriptionEntry, threadsMute, threadsSubscriptions, threadsUnsubscribe } from '../contracts.ts'

/**
 * The Subscriptions panel (VISION collaboration §27): one thread's turn-end notices, both directions — the threads it
 * hears under `Hears`, the threads hearing it under `Heard by` — each with the other thread's title, whether it wakes,
 * and the two things a person does to one: mute the wake (`threads.mute`) or stop it for good (`threads.unsubscribe`).
 * `threads.subscriptions` is the read; until now those were the CLI, the MCP tools and the TUI screen only.
 *
 * It writes only behind a press a person makes: Mute/Unmute runs on the click, Stop asks for a second press because a
 * stopped subscription is gone — the panel's own confirmation, not a person's approval.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads and writes through the page's own connection, and the shell gives
 * it a panel kind from the plugin's own `ui-metadata.ts` (`contributeUi`), loaded only when the panel is first opened.
 */

/** The threads the picker offers: the most recently updated ones, where a person looks for what they started. */
const threadWindow = 20

/** One thread the picker offers: its id for `threads.subscriptions`, its title for the person. */
const ThreadChoice = Schema.Struct({ id: Schema.String, title: Schema.String })

export const SubscriptionsMessage = UiSchema.TaggedEnum({
  ThreadsLoaded: { threads: Schema.Array(ThreadChoice) },
  PickedThread: { id: Schema.String },
  /** `threads.subscriptions` of one thread: what it hears (`watching`) and who hears it (`watchers`). */
  Loaded: { thread: Schema.String, watching: Schema.Array(SubscriptionEntry), watchers: Schema.Array(SubscriptionEntry) },
  ClickedMute: { subscriber: Schema.String, target: Schema.String, muted: Schema.Boolean },
  ClickedStop: { subscriber: Schema.String, target: Schema.String },
  /** A write landed: the panel reads the pair again, so a row shows the state it is in now. */
  Changed: {},
  Failed: { message: Schema.String },
})

/** The threads the picker offers, newest first (`threads.list`); the panel opens on the first. */
export class LoadThreads extends Command.Service<LoadThreads>()('subscriptions-island/LoadThreads', {
  args: {},
  success: SubscriptionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(threadsList, { limit: threadWindow }).pipe(
          Effect.match({
            onSuccess: page => SubscriptionsMessage.ThreadsLoaded({ threads: page.threads.map(thread => ({ id: thread.id, title: thread.title })) }),
            onFailure: error => SubscriptionsMessage.Failed({ message: `Could not read the threads: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

/** `threads.subscriptions` of the picked thread: both directions, each row with its muted state. */
export class LoadSubscriptions extends Command.Service<LoadSubscriptions>()('subscriptions-island/LoadSubscriptions', {
  args: { thread: Schema.String },
  success: SubscriptionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client.invoke(threadsSubscriptions, { thread }).pipe(
          Effect.match({
            onSuccess: answer => SubscriptionsMessage.Loaded({ thread: answer.thread, watching: answer.watching, watchers: answer.watchers }),
            onFailure: error => SubscriptionsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `threads.mute` on one pair: the subscription stays, its wake stops (`muted`) or starts again. */
export class SetMuted extends Command.Service<SetMuted>()('subscriptions-island/SetMuted', {
  args: { subscriber: Schema.String, target: Schema.String, muted: Schema.Boolean },
  success: SubscriptionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ subscriber, target, muted }: { readonly subscriber: string; readonly target: string; readonly muted: boolean }) =>
        client.invoke(threadsMute, { thread: subscriber, target, muted }).pipe(
          Effect.match({
            onSuccess: () => SubscriptionsMessage.Changed(),
            onFailure: error => SubscriptionsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `threads.unsubscribe` on one pair: the subscriber stops hearing the target's turn ends. Idempotent. */
export class StopWatch extends Command.Service<StopWatch>()('subscriptions-island/StopWatch', {
  args: { subscriber: Schema.String, target: Schema.String },
  success: SubscriptionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ subscriber, target }: { readonly subscriber: string; readonly target: string }) =>
        client.invoke(threadsUnsubscribe, { threadId: target, subscriberThreadId: subscriber }).pipe(
          Effect.match({
            onSuccess: () => SubscriptionsMessage.Changed(),
            onFailure: error => SubscriptionsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  /** The list item is a frame only: the row inside carries the padding and the separator. */
  item: css.class({ display: 'block' }),
  row: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    fontSize: 'sm',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  name: css.class({ flexGrow: 1, minWidth: 0, fontWeight: 'medium', overflowWrap: 'anywhere' }),
  state: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  empty: css.class({ paddingBlock: 1.25, paddingInline: 1.75 }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  heading: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, fontSize: 'sm', color: 'fg-muted' }),
}

const SubscriptionsModel = Schema.Struct({
  /** The threads the picker offers, as `threads.list` answered; empty until it has. */
  threads: Schema.Array(ThreadChoice),
  /** The thread the panel reads: the newest one until a person picks another; null while there is none. */
  thread: Schema.NullOr(Schema.String),
  /** What the picked thread hears (`threads.subscriptions`), each row the thread at the other end. */
  watching: Schema.Array(SubscriptionEntry),
  /** Who hears the picked thread, in the same shape. */
  watchers: Schema.Array(SubscriptionEntry),
  /** The pair `<subscriber>:<target>` whose Stop was pressed once; null when no Stop waits for its second press. */
  armed: Schema.NullOr(Schema.String),
  /** Whether a write is in flight: a row waits, so one press makes one change. */
  busy: Schema.Boolean,
  /** Why the last read or write failed, with the next step; `''` when nothing did. */
  error: Schema.String,
})

type SubscriptionsModel = typeof SubscriptionsModel.Type

const SubscriptionsDef = Html.component({ name: 'Subscriptions', model: SubscriptionsModel, message: SubscriptionsMessage, events: IslandEvents })

/** A pair as one key: the row's identity, and what Stop's second press compares against. */
const pairOf = (subscriber: string, target: string) => `${subscriber}:${target}`

/** The other end's name: its title, or `(gone)` for a thread that was deleted while the subscription stayed. */
const nameOf = (entry: SubscriptionEntry) => entry.title ?? '(gone)'

/**
 * One subscription: the other thread, whether it wakes this one, and the two actions. `Hears` rows have the picked
 * thread as the subscriber, `Heard by` rows as the target, which is what Mute and Stop pass to the operations.
 */
const rowView = SubscriptionsDef.fragment((h, model: SubscriptionsModel, subscriber: string, target: string, entry: SubscriptionEntry) => {
  const pair = pairOf(subscriber, target)
  return h.li
    .key(pair)
    .attr('data-pair', pair)
    .class(styles.item)
    .children(
      h.div.class(styles.row).children(
        h.span.class(styles.name).children(nameOf(entry)),
        h.span
          .attr('data-state', entry.muted ? 'muted' : 'wakes')
          .class(styles.state)
          .children(entry.muted ? 'muted' : 'wakes'),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button' }, onPress: SubscriptionsMessage.ClickedMute({ subscriber, target, muted: !entry.muted }) })
            .attr('data-action', 'mute')
            .class(buttonClasses.secondarySm)
            .children(entry.muted ? 'Unmute' : 'Mute'),
          // A native button: its label says what the next press does, and a press always reaches the island.
          Button(h, { props: { type: 'button' }, onPress: SubscriptionsMessage.ClickedStop({ subscriber, target }) })
            .attr('data-action', 'stop')
            .class(model.armed === pair ? buttonClasses.primarySm : buttonClasses.secondarySm)
            .children(model.armed === pair ? 'Press again to stop' : 'Stop'),
        ),
      ),
    )
})

/** One direction: its heading, and one row per subscription, or the sentence that says there is none. */
const listView = SubscriptionsDef.fragment(
  (h, model: SubscriptionsModel, direction: 'hears' | 'heard-by', id: string, heading: string, empty: string, rows: ReadonlyArray<SubscriptionEntry>) =>
    h.section.class(styles.section).children(
      h.h2.class(styles.heading).children(heading),
      h.ul
        .attr('id', id)
        .class(panelClasses.list)
        .children(
          ...(rows.length === 0
            ? [h.li.key('empty').class(classes(styles.empty, panelClasses.note)).children(empty)]
            : // `Hears`: the picked thread is the subscriber. `Heard by`: it is the one being heard.
              rows.map(entry =>
                direction === 'hears' ? rowView(h, model, model.thread ?? '', entry.thread, entry) : rowView(h, model, entry.thread, model.thread ?? '', entry),
              )),
        ),
    ),
)

export const SubscriptionsNoDeps = SubscriptionsDef.make({
  init: $ =>
    $.set({
      threads: [],
      thread: null,
      watching: [],
      watchers: [],
      armed: null,
      busy: false,
      error: '',
    }).run(LoadThreads.make()),
  update: {
    // The panel opens on the newest thread and reads it; a pick a person already made survives a later answer.
    ThreadsLoaded: ($, { threads }) => {
      const thread = $.model.thread !== null && threads.some(choice => choice.id === $.model.thread) ? $.model.thread : (threads[0]?.id ?? null)
      const next = $.evolve({ threads, thread, armed: null, error: '' })
      return thread === null ? next : next.run(LoadSubscriptions.make({ thread }))
    },
    // A pick of another thread reads that thread; a pick of the one shown keeps the rows it already has.
    PickedThread: ($, { id }) =>
      id === $.model.thread
        ? $.evolve({ armed: null })
        : $.evolve({ thread: id, watching: [], watchers: [], armed: null, error: '' }).run(LoadSubscriptions.make({ thread: id })),
    Loaded: ($, { thread, watching, watchers }) => $.evolve({ thread, watching, watchers, armed: null, busy: false, error: '' }),
    ClickedMute: ($, { subscriber, target, muted }) =>
      $.model.busy ? $.evolve({ armed: null }) : $.evolve({ armed: null, busy: true, error: '' }).run(SetMuted.make({ subscriber, target, muted })),
    // Stop's first press only arms the pair; the second stops it. Any other press on another row arms that one instead.
    ClickedStop: ($, { subscriber, target }) => {
      const pair = pairOf(subscriber, target)
      if ($.model.busy) return $.evolve({})
      return $.model.armed === pair ? $.evolve({ armed: null, busy: true, error: '' }).run(StopWatch.make({ subscriber, target })) : $.evolve({ armed: pair })
    },
    Changed: $ => {
      const thread = $.model.thread
      return thread === null ? $.evolve({ busy: false }) : $.evolve({ armed: null, busy: false }).run(LoadSubscriptions.make({ thread }))
    },
    Failed: ($, { message }) => $.evolve({ armed: null, busy: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'subscriptions-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, { title: 'Subscriptions', subtitle: 'Which threads hear this one finish, and which ones it hears.' }),
        model.error === '' ? h.p.attr('id', 'subscriptions-error') : PanelParts.error(h, { message: model.error, id: 'subscriptions-error' }),
        h.label.class(styles.field).children(
          'Thread',
          SelectField(h, {
            key: 'thread',
            props: {
              id: 'subscriptions-thread',
              label: 'Thread',
              value: model.thread ?? '',
              disabled: model.threads.length === 0,
              wide: true,
              options:
                model.threads.length === 0
                  ? [{ value: '', label: 'No thread yet' }]
                  : model.threads.map(thread => ({ value: thread.id, label: thread.title === '' ? thread.id : thread.title })),
            },
            onEmit: ({ value }) => SubscriptionsMessage.PickedThread({ id: value }),
          }),
        ),
        // A read that failed knows nothing about the pair: the alert says why, and no empty state claims there is none.
        model.error === ''
          ? model.thread === null
            ? []
            : [
                listView(h, model, 'hears', 'subscriptions-hears', 'Hears', 'Hears no thread.', model.watching),
                listView(h, model, 'heard-by', 'subscriptions-heard-by', 'Heard by', 'No thread hears this one.', model.watchers),
              ]
          : [],
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const SubscriptionsEvents = IslandEvents

/** Subscriptions on Effect UI: its reads and writes go through the page's connection. */
export const Subscriptions = SubscriptionsNoDeps.pipe(Component.provide([LoadThreads.layer, LoadSubscriptions.layer, SetMuted.layer, StopWatch.layer]))

export default { component: Subscriptions, events: SubscriptionsEvents } satisfies IslandModule
