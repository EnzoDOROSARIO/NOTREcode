import { agentEvents } from '@maocode/agent-loop/contracts'
import { InboxEvent, inboxWatch } from '@maocode/inbox/contracts'
import { Thread, ThreadSearchHit, threadsList, threadsSearch, threadsWatch } from '@maocode/threads/contracts'
import { Clock, Duration, Effect, Queue, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { toasts } from '../ui/toast.ts'
import { PageUrl } from '../ui/url.ts'
import { placeable } from './lazy-bundle.ts'
import { ThreadRow } from './thread-list-helpers.ts'

/** One page of the sidebar: small enough to page, large enough that most lists never ask for a second. */
export const pageSize = 30

export const Model = Schema.Struct({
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
  /** The thread whose row menu (`⋯`: Rename, Fork, Archive, Open to the side) is open; `''` for none. */
  menu: Schema.String,
  /** The row whose title is being edited inline, prefilled with the current title. */
  renaming: Schema.NullOr(Schema.Struct({ threadId: Schema.String, title: Schema.String })),
  /** The one toast on screen: what happened, and the archived thread Undo brings back. */
  toast: Schema.NullOr(Schema.Struct({ id: Schema.Int, message: Schema.String, unarchive: Schema.optionalKey(Schema.String) })),
  /** The id the next toast takes, so an old timer never dismisses a newer toast. */
  toastSeq: Schema.Int,
  /** Project groups the user folded shut, by the group's key (its project path, `''` for none); their rows hide. */
  collapsed: Schema.Array(Schema.String),
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  StartedNew: {},
  /** `newTab`: open beside the current thread (middle click, Ctrl/⌘+Enter) instead of in its panel. */
  Selected: { threadId: Schema.String, title: Schema.String, newTab: Schema.optionalKey(Schema.Boolean) },
  ArchiveThread: { threadId: Schema.String },
  Archived: { threadId: Schema.String },
  UndoArchive: { threadId: Schema.String },
  Unarchived: { threadId: Schema.String },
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
  ToggledRowMenu: { threadId: Schema.String },
  ClosedRowMenu: {},
  BeganRename: { threadId: Schema.String, title: Schema.String },
  TypedRename: { value: Schema.String },
  CommittedRename: { threadId: Schema.String },
  CancelledRename: {},
  Renamed: { threadId: Schema.String, title: Schema.String },
  ForkThread: { threadId: Schema.String },
  Forked: { threadId: Schema.String, title: Schema.String },
  Toasted: { message: Schema.String },
  ToastExpired: { id: Schema.Int },
  DismissedToast: {},
  ToggledProject: { project: Schema.String },
})
export type Message = typeof Message.Type

/** What the thread list tells the shell: the thread the user picked, or that they want a new one. */
export const SelectedThread = Schema.TaggedStruct('SelectedThread', { threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean })
export const StartedThread = Schema.TaggedStruct('StartedThread', {})
/** The archived thread's tab closes: an archived thread is read-only, so an open tab would only offer dead actions. */
export const ArchivedThread = Schema.TaggedStruct('ArchivedThread', { threadId: Schema.String })
export const ThreadListOut = Schema.Union([SelectedThread, StartedThread, ArchivedThread])
export type ThreadListOut = typeof ThreadListOut.Type

export const LoadThreadsPage = Command.define('LoadThreadsPage', {
  args: { cursor: Schema.optionalKey(Schema.String), append: Schema.Boolean },
  messages: [Message.ReceivedPage, Message.Failed],
  execute: ({ cursor, append }: { readonly cursor?: string; readonly append: boolean }) =>
    KernelClient.use(client => client.invoke(threadsList, cursor === undefined ? { limit: pageSize } : { limit: pageSize, cursor })).pipe(
      Effect.map(page => Message.ReceivedPage({ threads: page.threads, next: page.next, append })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** Viewing a thread reads its inbox rows: `inbox.markRead`, so every other client's badge clears too. */
const threadRows = (items: ReadonlyArray<{ readonly id: string; readonly thread: string | null; readonly status: string }>) =>
  items.flatMap(item => (item.thread === null || item.status !== 'unread' ? [] : [{ id: item.id, thread: item.thread }]))

/** Applies one `inbox.watch` element to the unread rows: a snapshot replaces them, deltas add or drop one. */
export const applyInbox = (unread: Model['unread'], event: InboxEvent): Model['unread'] => {
  if (event._tag === 'Snapshot') return threadRows(event.items)
  const id = event._tag === 'Removed' ? event.id : event.item.id
  const rest = unread.filter(row => row.id !== id)
  return event._tag === 'Removed' ? rest : [...rest, ...threadRows([event.item])]
}

export const ReadClock = Command.define('ReadClock', {
  messages: [Message.Ticked],
  execute: Effect.map(Clock.currentTimeMillis, now => Message.Ticked({ now })),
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
    // `api.toast` for plugin UI (`ui/toast.ts`): the list owns the one visible toast and its timer.
    toasts: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.callback<Message>(queue =>
            Effect.gen(function* () {
              yield* Effect.acquireRelease(
                Effect.sync(() => toasts.subscribe(input => Queue.offerUnsafe(queue, Message.Toasted({ message: input.message })))),
                unsubscribe => Effect.sync(unsubscribe),
              )
              return yield* Effect.never
            }),
          ),
      },
    ),
  }))

/** What the shell hands the list: the thread the main column shows, and the threads open in any panel. */
export interface Inputs {
  /** The thread the main column shows, so its row reads as current. */
  readonly activeId: string
  /** Threads open in any panel: their rows never wear an unread badge. */
  readonly openIds: ReadonlyArray<string>
}

let loadThreadList: () => void = () => undefined

/** Empty until the list's body loads (the first draw asks for it), so the page's entry chunk stays under its budget. */
const listLoading = defineView<Model, Message, Inputs>((_model, _inputs, h) => {
  loadThreadList()
  return h.div([h.Id('thread-list'), h.DataAttribute('busy', '')], [])
})

/**
 * The thread list as a UI contribution: one `threads.list` page, more on the bottom sentinel, a debounced search, and
 * a project grouping with row actions. Its update and view load with its own chunk (`thread-list-body.ts`), on the
 * first draw: the row menu and the toast are interaction code, not first-paint code.
 */
const threadList = Bundle.lazy(
  {
    name: 'ThreadList',
    Model,
    Message,
    init: () => ({
      model: {
        threads: [],
        next: null,
        query: PageUrl.readParam('q'),
        hits: [],
        searching: PageUrl.readParam('q') !== '',
        loadingMore: false,
        now: 0,
        error: '',
        unread: [],
        opened: '',
        menu: '',
        renaming: null,
        toast: null,
        toastSeq: 0,
        collapsed: [],
      },
      commands: [LoadThreadsPage({ append: false }), ReadClock()],
    }),
    subscriptions,
    while: listLoading,
  },
  () => import('./thread-list-body.ts').then(chunk => chunk.body),
)

/** The thread list's live rows: the shell draws it in a panel, and its body loads on that first draw. */
export const ThreadList = placeable(threadList)

loadThreadList = threadList.load
