import { agentEvents } from '@maocode/agent-loop/contracts'
import { InboxEvent, inboxMarkRead, inboxWatch } from '@maocode/inbox/contracts'
import { threadsArchive, Thread, ThreadSearchHit, threadsList, threadsSearch, threadsWatch } from '@maocode/threads/contracts'
import { Clock, Duration, Effect, Option, Queue, Schema, Stream } from 'effect'
import { Command, Mount, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { ButtonStyles, pressable } from '../ui/button.ts'
import { viewer } from '../viewer.ts'
import { ThreadRow } from './thread-list-helpers.ts'

/** One page of the sidebar: small enough to page, large enough that most lists never ask for a second. */
const pageSize = 30

const Model = Schema.Struct({
  threads: Schema.Array(Thread),
  /** The cursor of the next page, from `threads.list`; null on the last one. */
  next: Schema.NullOr(Schema.String),
  /** What the search field holds; while it is not empty the list shows `threads.search` hits instead. */
  query: Schema.String,
  hits: Schema.Array(ThreadSearchHit),
  searching: Schema.Boolean,
  loadingMore: Schema.Boolean,
  /** The clock the row ages are drawn against, ticked by a subscription so the view stays pure. */
  now: Schema.Number,
  error: Schema.String,
  /** Unread inbox rows that belong to a thread (notifications, approvals, mentions): the row badges count them. */
  unread: Schema.Array(Schema.Struct({ id: Schema.String, thread: Schema.String })),
  /** The thread last picked here: its rows are marked read as they arrive, because the user is looking at it. */
  opened: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  StartedNew: {},
  /** `newTab`: open beside the current thread (middle click, Ctrl/⌘+Enter) instead of in its panel. */
  Selected: { threadId: Schema.String, title: Schema.String, newTab: Schema.optionalKey(Schema.Boolean) },
  ArchiveThread: { threadId: Schema.String },
  Archived: { threadId: Schema.String },
  Refresh: {},
  ReceivedPage: { threads: Schema.Array(Thread), next: Schema.NullOr(Schema.String), append: Schema.Boolean },
  TypedQuery: { value: Schema.String },
  ClearedQuery: {},
  FoundHits: { hits: Schema.Array(ThreadSearchHit) },
  SearchFailed: { message: Schema.String },
  ReachedEnd: {},
  Ticked: { now: Schema.Number },
  ReceivedInbox: { event: InboxEvent },
  MarkedRead: {},
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

/** What the thread list tells the shell: the thread the user picked, or that they want a new one. */
const SelectedThread = Schema.TaggedStruct('SelectedThread', { threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean })
const StartedThread = Schema.TaggedStruct('StartedThread', {})
const ThreadListOut = Schema.Union([SelectedThread, StartedThread])
type ThreadListOut = typeof ThreadListOut.Type

const LoadThreadsPage = Command.define('LoadThreadsPage', {
  args: { cursor: Schema.optionalKey(Schema.String), append: Schema.Boolean },
  messages: [Message.ReceivedPage, Message.Failed],
  execute: ({ cursor, append }: { readonly cursor?: string; readonly append: boolean }) =>
    KernelClient.use(client => client.invoke(threadsList, cursor === undefined ? { limit: pageSize } : { limit: pageSize, cursor })).pipe(
      Effect.map(page => Message.ReceivedPage({ threads: page.threads, next: page.next, append })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const ArchiveThread = Command.define('ArchiveThread', {
  args: { threadId: Schema.String },
  messages: [Message.Archived, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsArchive, { thread: threadId })).pipe(
      Effect.map(thread => Message.Archived({ threadId: thread.id })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** Viewing a thread reads its inbox rows: `inbox.markRead`, so every other client's badge clears too. */
const MarkRead = Command.define('MarkRead', {
  args: { ids: Schema.Array(Schema.String) },
  messages: [Message.MarkedRead, Message.Failed],
  execute: ({ ids }: { readonly ids: ReadonlyArray<string> }) => {
    const [first, ...rest] = ids
    if (first === undefined) return Effect.succeed(Message.MarkedRead())
    return KernelClient.use(client => client.invoke(inboxMarkRead, { ids: [first, ...rest] })).pipe(
      Effect.map(() => Message.MarkedRead()),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    )
  },
})

const threadRows = (items: ReadonlyArray<{ readonly id: string; readonly thread: string | null; readonly status: string }>) =>
  items.flatMap(item => (item.thread === null || item.status !== 'unread' ? [] : [{ id: item.id, thread: item.thread }]))

/** Applies one `inbox.watch` element to the unread rows: a snapshot replaces them, deltas add or drop one. */
export const applyInbox = (unread: Model['unread'], event: InboxEvent): Model['unread'] => {
  if (event._tag === 'Snapshot') return threadRows(event.items)
  const id = event._tag === 'Removed' ? event.id : event.item.id
  const rest = unread.filter(row => row.id !== id)
  return event._tag === 'Removed' ? rest : [...rest, ...threadRows([event.item])]
}

const ReadClock = Command.define('ReadClock', {
  messages: [Message.Ticked],
  execute: Effect.map(Clock.currentTimeMillis, now => Message.Ticked({ now })),
})

/** The sentinel after the last row: reaching it loads the next page with the cursor `threads.list` returned. */
const ReachedEnd = Mount.defineStream('ThreadListReachedEnd', {
  messages: [Message.ReachedEnd],
  execute: ({ element }) =>
    Stream.callback<typeof Message.ReachedEnd.Type>(queue =>
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new IntersectionObserver(
              entries => {
                if (entries.some(entry => entry.isIntersecting)) Queue.offerUnsafe(queue, Message.ReachedEnd())
              },
              { root: element.closest('.thread-list'), rootMargin: '200px' },
            )
            observer.observe(element)
            return observer
          }),
          observer => Effect.sync(() => observer.disconnect()),
        )
        return yield* Effect.never
      }),
    ),
})

const mergePage = (current: ReadonlyArray<Thread>, page: ReadonlyArray<Thread>): ReadonlyArray<Thread> => {
  const known = new Set(current.map(thread => thread.id))
  return [...current, ...page.filter(thread => !known.has(thread.id))]
}

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadListOut, KernelClient>>(message, {
    Selected: ({ threadId, title, newTab }) => {
      const ids = model.unread.filter(row => row.thread === threadId).map(row => row.id)
      return {
        model: { ...model, query: '', hits: [], searching: false, opened: threadId },
        outMessage: SelectedThread.make({ threadId, title, newTab: newTab === true }),
        ...(ids.length === 0 ? {} : { commands: [MarkRead({ ids })] }),
      }
    },
    StartedNew: () => ({ model: { ...model, query: '', hits: [], opened: '' }, outMessage: StartedThread.make({}) }),
    ReceivedInbox: ({ event }) => {
      const unread = applyInbox(model.unread, event)
      const before = new Set(model.unread.map(row => row.id))
      // Only rows new to this list: one already asked for is read once the removal arrives.
      const seen = model.opened === '' ? [] : unread.filter(row => row.thread === model.opened && !before.has(row.id)).map(row => row.id)
      return seen.length === 0 ? { model: { ...model, unread } } : { model: { ...model, unread }, commands: [MarkRead({ ids: seen })] }
    },
    MarkedRead: () => ({ model }),
    ArchiveThread: ({ threadId }) => ({ model, commands: [ArchiveThread({ threadId })] }),
    Archived: ({ threadId }) => ({
      model: {
        ...model,
        threads: model.threads.filter(thread => thread.id !== threadId),
        hits: model.hits.filter(hit => hit.thread.id !== threadId),
      },
    }),
    Refresh: () => ({ model, commands: [LoadThreadsPage({ append: false })] }),
    ReceivedPage: ({ threads, next, append }) => ({
      model: {
        ...model,
        threads: append ? mergePage(model.threads, threads) : threads,
        next,
        loadingMore: false,
        error: '',
      },
      commands: [ReadClock()],
    }),
    TypedQuery: ({ value }) => ({ model: { ...model, query: value, hits: [], searching: value.trim() !== '', error: '' } }),
    ClearedQuery: () => ({ model: { ...model, query: '', hits: [], searching: false, error: '' } }),
    FoundHits: ({ hits }) => ({ model: { ...model, hits, searching: false, error: '' } }),
    SearchFailed: ({ message: error }) => ({ model: { ...model, searching: false, error } }),
    ReachedEnd: () =>
      model.next === null || model.loadingMore || model.query.trim() !== ''
        ? { model }
        : {
            model: { ...model, loadingMore: true },
            commands: [LoadThreadsPage({ cursor: model.next, append: true })],
          },
    Ticked: ({ now }) => ({ model: { ...model, now } }),
    Failed: ({ message: error }) => ({ model: { ...model, searching: false, loadingMore: false, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // The server's own feed: a thread created anywhere (another client, `threads new --remote-url`, a phone) is
    // `Upserted` as it is made, without waiting for a turn to start. Its snapshot is the page already loaded.
    threads: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(threadsWatch, {})))).pipe(
            Stream.filter(event => event._tag !== 'Snapshot'),
            Stream.map(() => Message.Refresh()),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
    // A finished turn bumps its thread's updatedAt, so the first page is read again and a new thread shows up.
    turns: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, {})))).pipe(
            Stream.filter(event => event._tag !== 'Lagged' && ThreadRow.refreshesOn(event)),
            Stream.map(() => Message.Refresh()),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
    // Typing restarts the entry, so the delay debounces: only the query that rests for 150 ms reaches the kernel.
    search: entry(
      { query: Schema.String },
      {
        modelToDependencies: model => ({ query: model.query }),
        dependenciesToStream: ({ query }) => {
          const trimmed = query.trim()
          if (trimmed === '') return Stream.empty
          return Stream.fromEffect(
            Effect.sleep(Duration.millis(150)).pipe(
              Effect.andThen(KernelClient.use(client => client.invoke(threadsSearch, { query: trimmed, limit: 20 }))),
              Effect.map(result => Message.FoundHits({ hits: result.hits })),
              Effect.catch(error => Effect.succeed(Message.SearchFailed({ message: describeError(error) }))),
            ),
          )
        },
      },
    ),
    // Unread rows only: a row read anywhere (this page, another client, `mao inbox read`) arrives as a removal.
    inbox: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(inboxWatch, { status: 'unread' })))).pipe(
            Stream.map(event => Message.ReceivedInbox({ event })),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
    clock: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () => Stream.tick('30 seconds').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => Message.Ticked({ now })))),
      },
    ),
  }))

const NewThreadStyle = ButtonStyles.ghost
const ArchiveStyle = ButtonStyles.iconSm
const ClearStyle = ButtonStyles.primarySm

const selectBase = {
  display: 'flex',
  flex: 1,
  alignItems: 'center',
  gap: 1,
  minWidth: 0,
  minHeight: '32px',
  paddingInline: 1.25,
  border: 0,
  borderRadius: 'md',
  backgroundColor: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 'md',
  textAlign: 'left',
  cursor: 'pointer',
  phone: { minHeight: '44px' },
} as const

const ageBase = {
  color: 'fg-subtle',
  fontSize: 'xs',
  fontVariantNumeric: 'tabular-nums',
  wide: { _groupHover: { visibility: 'hidden' }, _groupFocusWithin: { visibility: 'hidden' } },
} as const

const styles = {
  list: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflowY: 'auto', paddingTop: 0, paddingInline: 1, paddingBottom: 1 }),
  searchBox: css.class({ position: 'sticky', top: 0, zIndex: 2, flex: 'none', marginBottom: 1, color: 'fg-subtle' }),
  searchIcon: css.class({ position: 'absolute', top: 0, bottom: 0, left: '10px', display: 'flex', alignItems: 'center', pointerEvents: 'none' }),
  search: css.class({
    boxSizing: 'border-box',
    width: '100%',
    height: '30px',
    paddingBlock: 0,
    paddingRight: 1.25,
    paddingLeft: 4,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'bg-hover',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    appearance: 'none',
    _placeholder: { color: 'fg-subtle' },
    _focus: { borderColor: 'accent', backgroundColor: 'bg-raised' },
    '&::-webkit-search-cancel-button': { appearance: 'none' },
    phone: { height: '44px' },
  }),
  empty: css.class({ marginBlock: 1, marginInline: 1.25, color: 'fg-subtle', fontSize: 'sm' }),
  newThread: css.class({ justifyContent: 'flex-start', width: '100%', marginBottom: 1, fontWeight: 'medium' }),
  threads: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    borderRadius: 'md',
    _hover: { '&:not([data-active="true"])': { backgroundColor: 'bg-hover' } },
    '&:not([data-active="true"]):focus-within': { backgroundColor: 'bg-hover' },
    '&[data-active="true"]': { backgroundColor: 'bg-active' },
  }),
  select: css.class(selectBase, { paddingBlock: 0.75 }),
  hitSelect: css.class(selectBase, {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 'px',
    overflow: 'hidden',
    $raw: { paddingBlock: '7px', paddingRight: '44px' },
  }),
  title: css.class({ flex: 1, minWidth: 0 }),
  snippet: css.class({ display: 'block', width: '100%', color: 'fg-subtle', fontSize: 'xs' }),
  age: css.class(ageBase),
  creator: css.class({ flex: 'none', maxWidth: '7rem', color: 'fg-subtle', fontSize: 'xs' }),
  hitTitleRow: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, width: '100%', minWidth: 0 }),
  archive: css.class({
    position: 'absolute',
    right: '2px',
    opacity: 0,
    _groupHover: { opacity: 1 },
    _groupFocusWithin: { opacity: 1 },
    touch: { opacity: 1 },
    phone: { position: 'static', opacity: 1 },
  }),
  sentinel: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px', color: 'fg-subtle', fontSize: 'xs' }),
  unread: css.class({
    flex: 'none',
    minWidth: '18px',
    paddingInline: 0.5,
    borderRadius: 'full',
    backgroundColor: 'accent',
    color: 'bg',
    fontSize: 'xs',
    fontWeight: 'medium',
    lineHeight: 'tight',
    textAlign: 'center',
  }),
}

const unreadBadge = (model: Model, threadId: string, openIds: ReadonlyArray<string>, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const count = ThreadRow.unreadCount(model.unread, threadId, openIds)
  return count === 0
    ? []
    : [h.span([h.Class(styles.unread), h.DataAttribute('part', 'unread'), h.AriaLabel(`${count} unread`)], [count > 99 ? '99+' : String(count)])]
}

/** `group` is the marker the row's hover and focus conditions (`_groupHover`, `_groupFocusWithin`) look for. */
const rowClass = classes('group', styles.row)

interface Inputs {
  /** The thread the main column shows, so its row reads as current. */
  readonly activeId: string
  /** Threads open in any panel: their rows never wear an unread badge. */
  readonly openIds: ReadonlyArray<string>
}

const row = (model: Model, thread: Thread, inputs: Inputs, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    thread.id,
    [h.Class(rowClass), h.DataAttribute('active', thread.id === inputs.activeId ? 'true' : 'false')],
    [
      h.button(
        [
          h.Id(`select-${thread.id}`),
          h.Class(styles.select),
          ...(thread.id === inputs.activeId ? [h.AriaCurrent('page')] : []),
          h.OnClick(Message.Selected({ threadId: thread.id, title: thread.title })),
          h.OnPointerDown((_type, button) =>
            button === 1 ? Option.some(Message.Selected({ threadId: thread.id, title: thread.title, newTab: true })) : Option.none(),
          ),
          h.OnKeyDownPreventDefault((key, modifiers) =>
            key === 'Enter' && (modifiers.metaKey || modifiers.ctrlKey)
              ? Option.some(Message.Selected({ threadId: thread.id, title: thread.title, newTab: true }))
              : Option.none(),
          ),
        ],
        [
          h.span([h.Class(classes(styles.title, truncate))], [thread.title]),
          ...Option.match(ThreadRow.creator(thread, viewer.participant), {
            onNone: () => [],
            onSome: id => [h.span([h.Class(classes(styles.creator, truncate)), h.DataAttribute('creator', id), h.Title(`started by ${id}`)], [id])],
          }),
          ...unreadBadge(model, thread.id, inputs.openIds, h),
          h.span([h.Class(styles.age)], [Format.relativeTime({ now: model.now, at: thread.updatedAt })]),
        ],
      ),
      Button.view(
        {
          label: `Archive ${thread.title}`,
          icon: icon('archive', h),
          style: ArchiveStyle,
          onClick: Message.ArchiveThread({ threadId: thread.id }),
          attributes: { button: [h.Id(`archive-${thread.id}`), h.Class(styles.archive)] },
        },
        h,
      ),
    ],
  )

const hitRow = (model: Model, hit: ThreadSearchHit, inputs: Inputs, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    hit.thread.id,
    [h.Class(rowClass), h.DataAttribute('active', hit.thread.id === inputs.activeId ? 'true' : 'false')],
    [
      h.button(
        [h.Class(styles.hitSelect), h.OnClick(Message.Selected({ threadId: hit.thread.id, title: hit.thread.title }))],
        [
          h.span(
            [h.Class(styles.hitTitleRow)],
            [
              h.span([h.Class(classes(styles.title, truncate))], [hit.thread.title]),
              h.span([h.Class(styles.age)], [Format.relativeTime({ now: model.now, at: hit.thread.updatedAt })]),
            ],
          ),
          h.span([h.Class(classes(styles.snippet, truncate))], [hit.snippet]),
        ],
      ),
    ],
  )

const listView = (model: Model, inputs: Inputs, h: HtmlBuilder<Message>): Html => {
  const searchActive = model.query.trim() !== ''
  if (searchActive)
    return model.hits.length === 0
      ? h.div(
          [h.Id('threads-empty-block')],
          [
            h.p([h.Id('threads-empty'), h.Class(styles.empty)], [model.searching ? 'Searching…' : 'No threads found.']),
            // The search found nothing: the one next action is to drop the query and see every thread again.
            ...(model.searching
              ? []
              : [
                  Button.view(
                    {
                      label: 'Clear search',
                      style: ClearStyle,
                      onClick: Message.ClearedQuery(),
                      attributes: { button: [h.Id('threads-clear-search'), h.Class(pressable)] },
                    },
                    h,
                  ),
                ]),
          ],
        )
      : h.ul(
          [h.Id('threads'), h.Class(styles.threads), h.AriaLabel('Search results')],
          model.hits.map(hit => hitRow(model, hit, inputs, h)),
        )
  const threads = [...model.threads].filter(thread => thread.archivedAt === null).sort((left, right) => right.updatedAt - left.updatedAt)
  return h.ul(
    [h.Id('threads'), h.Class(styles.threads), h.AriaLabel('Threads')],
    [
      ...threads.map(thread => row(model, thread, inputs, h)),
      ...(model.next === null
        ? []
        : [
            h.li(
              [h.Id('threads-more'), h.Class(styles.sentinel), h.AriaHidden(true), h.OnMount(ReachedEnd())],
              [h.span([], [model.loadingMore ? 'Loading…' : '']), h.span([h.Class(srOnly)], ['Load more threads'])],
            ),
          ]),
    ],
  )
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  return h.div(
    [h.Id('thread-list'), h.Class(styles.list)],
    [
      h.div(
        [h.Class(styles.searchBox)],
        [
          h.span([h.Class(styles.searchIcon)], [icon('search', h, '2xs')]),
          h.input([
            h.Id('thread-search'),
            h.Class(styles.search),
            h.Type('search'),
            h.AriaLabel('Search threads'),
            h.Placeholder('Search'),
            h.Value(model.query),
            h.OnInput(value => Message.TypedQuery({ value })),
            h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(Message.ClearedQuery()) : Option.none())),
          ]),
        ],
      ),
      Button.view(
        {
          label: 'New thread',
          icon: icon('plus', h),
          style: NewThreadStyle,
          onClick: Message.StartedNew(),
          attributes: { button: [h.Id('new-thread'), h.Class(styles.newThread)] },
        },
        h,
      ),
      model.error === '' ? h.p([h.Id('thread-list-error')], []) : h.p([h.Id('thread-list-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
      listView(model, inputs, h),
    ],
  )
})

/** The thread list as a UI contribution: one `threads.list` page, more on the bottom sentinel, and a debounced search. */
export const ThreadList = Bundle.make('ThreadList', {
  Model,
  Message,
  init: () => ({
    model: { threads: [], next: null, query: '', hits: [], searching: false, loadingMore: false, now: 0, error: '', unread: [], opened: '' },
    commands: [LoadThreadsPage({ append: false }), ReadClock()],
  }),
  update,
  subscriptions,
  view,
})

export { SelectedThread }
