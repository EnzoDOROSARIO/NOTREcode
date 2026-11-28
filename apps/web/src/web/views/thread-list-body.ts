import { inboxMarkRead } from '@maocode/inbox/contracts'
import { threadsArchive, Thread, ThreadSearchHit, threadsFork, threadsRename, threadsUnarchive } from '@maocode/threads/contracts'
import { Duration, Effect, Option, Queue, Schema, Stream } from 'effect'
import { Command, Mount, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { ButtonStyles, pressable } from '../ui/button.ts'
import { PageUrl } from '../ui/url.ts'
import { viewer } from '../viewer.ts'
import type { Inputs, Model, ThreadListOut } from './thread-list.ts'
import { ArchivedThread, applyInbox, LoadThreadsPage, Message, ReadClock, SelectedThread, StartedThread } from './thread-list.ts'
import { ThreadRow, type ThreadProjectGroup } from './thread-list-helpers.ts'

/**
 * The thread list's body: rows with a `⋯` menu (Rename inline, Fork, Archive, Open to the side), project groups,
 * the archive toast with Undo, and the list's own search. It loads as its own chunk on the list's first draw.
 */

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

const ArchiveThread = Command.define('ArchiveThread', {
  args: { threadId: Schema.String },
  messages: [Message.Archived, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsArchive, { thread: threadId })).pipe(
      Effect.map(thread => Message.Archived({ threadId: thread.id })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const UnarchiveThread = Command.define('UnarchiveThread', {
  args: { threadId: Schema.String },
  messages: [Message.Unarchived, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsUnarchive, { thread: threadId })).pipe(
      Effect.map(thread => Message.Unarchived({ threadId: thread.id })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const RenameThread = Command.define('RenameThread', {
  args: { threadId: Schema.String, title: Schema.String },
  messages: [Message.Renamed, Message.Failed],
  execute: ({ threadId, title }: { readonly threadId: string; readonly title: string }) =>
    KernelClient.use(client => client.invoke(threadsRename, { thread: threadId, title })).pipe(
      Effect.map(thread => Message.Renamed({ threadId: thread.id, title: thread.title })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const ForkThread = Command.define('ForkThread', {
  args: { threadId: Schema.String },
  messages: [Message.Forked, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsFork, { threadId })).pipe(
      Effect.map(thread => Message.Forked({ threadId: thread.id, title: thread.title })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** The one toast leaves after five seconds; its id keeps an older timer from dismissing a newer toast. */
const ExpireToast = Command.define('ExpireToast', {
  args: { id: Schema.Int },
  messages: [Message.ToastExpired],
  execute: ({ id }: { readonly id: number }) => Effect.sleep(Duration.millis(5000)).pipe(Effect.as(Message.ToastExpired({ id }))),
})

const withTitle = (threads: ReadonlyArray<Thread>, threadId: string, title: string): ReadonlyArray<Thread> =>
  threads.map(thread => (thread.id === threadId ? { ...thread, title } : thread))

const startToast = (model: Model, toast: { readonly message: string; readonly unarchive?: string }) => {
  const id = model.toastSeq + 1
  return { model: { ...model, toast: { id, ...toast }, toastSeq: id }, commands: [ExpireToast({ id })] }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadListOut, KernelClient>>(message, {
    Selected: ({ threadId, title, newTab }) => {
      const ids = model.unread.filter(row => row.thread === threadId).map(row => row.id)
      PageUrl.writeParams({ q: null })
      return {
        model: { ...model, query: '', hits: [], searching: false, opened: threadId, menu: '', renaming: null },
        outMessage: SelectedThread.make({ threadId, title, newTab: newTab === true }),
        ...(ids.length === 0 ? {} : { commands: [MarkRead({ ids })] }),
      }
    },
    StartedNew: () => {
      PageUrl.writeParams({ q: null })
      return { model: { ...model, query: '', hits: [], opened: '', menu: '', renaming: null }, outMessage: StartedThread.make({}) }
    },
    ReceivedInbox: ({ event }) => {
      const unread = applyInbox(model.unread, event)
      const before = new Set(model.unread.map(row => row.id))
      // Only rows new to this list: one already asked for is read once the removal arrives.
      const seen = model.opened === '' ? [] : unread.filter(row => row.thread === model.opened && !before.has(row.id)).map(row => row.id)
      return seen.length === 0 ? { model: { ...model, unread } } : { model: { ...model, unread }, commands: [MarkRead({ ids: seen })] }
    },
    MarkedRead: () => ({ model }),
    ArchiveThread: ({ threadId }) => ({ model: { ...model, menu: '' }, commands: [ArchiveThread({ threadId })] }),
    Archived: ({ threadId }) => {
      const title = model.threads.find(thread => thread.id === threadId)?.title ?? threadId
      const toasted = startToast(model, { message: ThreadRow.archiveToast(title), unarchive: threadId })
      return {
        model: {
          ...toasted.model,
          threads: model.threads.filter(thread => thread.id !== threadId),
          hits: model.hits.filter(hit => hit.thread.id !== threadId),
        },
        outMessage: ArchivedThread.make({ threadId }),
        commands: toasted.commands,
      }
    },
    UndoArchive: ({ threadId }) => ({ model: { ...model, toast: null }, commands: [UnarchiveThread({ threadId })] }),
    // The restored thread comes back through `threads.watch`; reading the page again keeps the age and order honest.
    Unarchived: () => ({ model: { ...model, toast: null }, commands: [LoadThreadsPage({ append: false })] }),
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
    TypedQuery: ({ value }) => {
      PageUrl.writeParams({ q: value.trim() === '' ? null : value })
      return { model: { ...model, query: value, hits: [], searching: value.trim() !== '', error: '' } }
    },
    ClearedQuery: () => {
      PageUrl.writeParams({ q: null })
      return { model: { ...model, query: '', hits: [], searching: false, error: '' } }
    },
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
    Failed: ({ message: error }) => ({ model: { ...model, searching: false, loadingMore: false, menu: '', renaming: null, error } }),
    ToggledRowMenu: ({ threadId }) => ({ model: { ...model, menu: model.menu === threadId ? '' : threadId, renaming: null } }),
    ClosedRowMenu: () => ({ model: { ...model, menu: '' } }),
    BeganRename: ({ threadId, title }) => ({ model: { ...model, menu: '', renaming: { threadId, title } } }),
    TypedRename: ({ value }) => ({ model: model.renaming === null ? model : { ...model, renaming: { ...model.renaming, title: value } } }),
    CommittedRename: ({ threadId }) => {
      const renaming = model.renaming
      if (renaming === null || renaming.threadId !== threadId) return { model: { ...model, renaming: null } }
      const title = ThreadRow.renameTitle(renaming.title)
      const current = model.threads.find(thread => thread.id === threadId)?.title
      // An empty name is refused in place: the field stays open with what was typed and the row says why, instead of
      // closing on the old title as if the rename had happened (QA 2026-11-28 item 9).
      if (title === null) return { model: { ...model, renaming: { ...renaming, title: renaming.title } } }
      if (title === current) return { model: { ...model, renaming: null } }
      return { model: { ...model, renaming: null }, commands: [RenameThread({ threadId, title })] }
    },
    CancelledRename: () => ({ model: { ...model, renaming: null } }),
    Renamed: ({ threadId, title }) => ({
      model: {
        ...model,
        threads: withTitle(model.threads, threadId, title),
        hits: model.hits.map(hit => (hit.thread.id === threadId ? { ...hit, thread: { ...hit.thread, title } } : hit)),
        renaming: null,
      },
    }),
    ForkThread: ({ threadId }) => ({ model: { ...model, menu: '' }, commands: [ForkThread({ threadId })] }),
    Forked: ({ threadId, title }) => ({ model: { ...model, menu: '' }, outMessage: SelectedThread.make({ threadId, title, newTab: false }) }),
    Toasted: ({ message }) => startToast(model, { message }),
    ToastExpired: ({ id }) => ({ model: model.toast?.id === id ? { ...model, toast: null } : model }),
    DismissedToast: () => ({ model: { ...model, toast: null } }),
    ToggledProject: ({ project }) => ({
      model: {
        ...model,
        collapsed: model.collapsed.includes(project) ? model.collapsed.filter(key => key !== project) : [...model.collapsed, project],
      },
    }),
  })

const mergePage = (current: ReadonlyArray<Thread>, page: ReadonlyArray<Thread>): ReadonlyArray<Thread> => {
  const known = new Set(current.map(thread => thread.id))
  return [...current, ...page.filter(thread => !known.has(thread.id))]
}

const NewThreadStyle = ButtonStyles.ghost
const ClearStyle = ButtonStyles.primarySm
const ToastActionStyle = ButtonStyles.ghostSm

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
  list: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    paddingTop: 0,
    paddingInline: 1,
    paddingBottom: 1,
  }),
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
  groups: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', margin: 0, padding: 0, listStyle: 'none' }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', margin: 0, padding: 0 }),
  groupHeader: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '24px',
    paddingInline: 1.25,
    paddingBlock: 0.25,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'xs',
    fontWeight: 'medium',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  groupChevron: css.class({ flex: 'none', transitionProperty: 'transform', transitionDuration: 'fast', transitionTimingFunction: 'out' }),
  groupChevronOpen: css.class({ transform: 'rotate(90deg)' }),
  groupLabel: css.class({ flex: 1, minWidth: 0 }),
  groupCount: css.class({ flex: 'none', fontVariantNumeric: 'tabular-nums' }),
  threads: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 'md',
    _hover: { '&:not([data-active="true"]):not([data-open="true"])': { backgroundColor: 'bg-hover' } },
    '&:not([data-active="true"]):not([data-open="true"]):focus-within': { backgroundColor: 'bg-hover' },
    '&[data-active="true"]': { backgroundColor: 'bg-active' },
  }),
  rowMain: css.class({ display: 'flex', alignItems: 'center', minWidth: 0 }),
  select: css.class(selectBase, { paddingBlock: 0.75, paddingRight: 0.5 }),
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
  rowActions: css.class({
    flex: 'none',
    opacity: 0,
    _groupHover: { opacity: 1 },
    _groupFocusWithin: { opacity: 1 },
    touch: { opacity: 1 },
    phone: { opacity: 1 },
  }),
  menu: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 'px',
    margin: 0,
    marginInline: 1.25,
    marginBottom: 0.5,
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  menuItem: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    width: '100%',
    paddingInline: 1.25,
    minHeight: '32px',
    phone: { minHeight: '44px' },
  }),
  rename: css.class({
    flex: 1,
    minWidth: 0,
    height: '32px',
    marginInline: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    phone: { height: '44px' },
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
  // In the thread list's flow, under the rows: the list is positioned, so the toast stays inside it and above the
  // sidebar's footer, where plugins keep their status items. Fixed to the window corner, it covered that footer's
  // controls at 1280, and the list's `paddingInline` left it half over the sidebar's edge at 390.
  toast: css.class({
    position: 'absolute',
    right: '4px',
    bottom: '4px',
    zIndex: 40,
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    maxWidth: 'calc(100% - 8px)',
    paddingBlock: 1.5,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'sm',
    // A slide with a short fade in, for the motion a toast has everywhere; `base.css` drops the slide when the
    // person asked for reduced motion.
    animation: 'rise 160ms var(--mao-ease-out) both',
    phone: { left: '4px', right: '4px', bottom: '4px', maxWidth: 'none' },
  }),
  toastMessage: css.class({ flex: 1, minWidth: 0 }),
}

const unreadBadge = (model: Model, threadId: string, openIds: ReadonlyArray<string>, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const count = ThreadRow.unreadCount(model.unread, threadId, openIds)
  return count === 0
    ? []
    : [h.span([h.Class(styles.unread), h.DataAttribute('part', 'unread'), h.AriaLabel(`${count} unread`)], [count > 99 ? '99+' : String(count)])]
}

/** `group` is the marker the row's hover and focus conditions (`_groupHover`, `_groupFocusWithin`) look for. */
const rowClass = classes('group')

const menuItem = (label: string, onClick: Message, h: HtmlBuilder<Message>): Html =>
  h.button([h.Type('button'), h.Role('menuitem'), h.Class(styles.menuItem), h.OnClick(onClick)], [label])

/** The row's `⋯` menu: Rename (inline), Fork, Archive, Open to the side. */
const rowMenu = (thread: Thread, h: HtmlBuilder<Message>): ReadonlyArray<Html> => [
  h.div(
    [h.Role('menu'), h.Class(styles.menu), h.AriaLabel(`Actions for ${thread.title}`)],
    [
      menuItem('Rename', Message.BeganRename({ threadId: thread.id, title: thread.title }), h),
      menuItem('Fork', Message.ForkThread({ threadId: thread.id }), h),
      menuItem('Archive', Message.ArchiveThread({ threadId: thread.id }), h),
      menuItem('Open to the side', Message.Selected({ threadId: thread.id, title: thread.title, newTab: true }), h),
    ],
  ),
]

const rowBody = (model: Model, thread: Thread, inputs: Inputs, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  if (model.renaming?.threadId === thread.id)
    return [
      h.input([
        h.Id(`rename-${thread.id}`),
        h.Class(styles.rename),
        h.Type('text'),
        h.Value(model.renaming.title),
        h.AriaLabel(`Rename ${thread.title}`),
        h.Autofocus(true),
        h.OnInput(value => Message.TypedRename({ value })),
        h.OnKeyDownPreventDefault((key, _modifiers) =>
          key === 'Enter'
            ? Option.some(Message.CommittedRename({ threadId: thread.id }))
            : key === 'Escape'
              ? Option.some(Message.CancelledRename())
              : Option.none(),
        ),
      ]),
      h.span([h.Class(srOnly)], ['Enter to save, Escape to cancel']),
      // The field is empty: the row says why Enter will not save it, and stays open.
      ...(model.renaming.title.trim() === ''
        ? [h.span([h.Id(`rename-empty-${thread.id}`), h.Class(inlineError), h.Role('alert')], ['A thread needs a title.'])]
        : []),
    ]
  return [
    h.button(
      [
        h.Id(`select-${thread.id}`),
        h.Class(styles.select),
        ...(thread.id === inputs.activeId ? [h.AriaCurrent('page')] : []),
        h.Title('Double-click to rename'),
        h.OnClick(Message.Selected({ threadId: thread.id, title: thread.title })),
        h.OnDoubleClick(Message.BeganRename({ threadId: thread.id, title: thread.title })),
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
  ]
}

const row = (model: Model, thread: Thread, inputs: Inputs, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    thread.id,
    [
      h.Class(classes(rowClass, styles.row)),
      h.DataAttribute('active', thread.id === inputs.activeId ? 'true' : 'false'),
      h.DataAttribute('open', model.menu === thread.id ? 'true' : 'false'),
      h.DataAttribute('thread', thread.id),
      h.OnKeyDownPreventDefault(key => (key === 'Escape' && model.menu === thread.id ? Option.some(Message.ClosedRowMenu()) : Option.none())),
    ],
    [
      h.div(
        [h.Class(styles.rowMain)],
        [
          ...rowBody(model, thread, inputs, h),
          ...(model.renaming?.threadId === thread.id
            ? []
            : [
                h.button(
                  [
                    h.Type('button'),
                    h.Class(classes(styles.rowActions, pressable)),
                    h.AriaLabel(`Thread actions for ${thread.title}`),
                    h.AriaHasPopup('menu'),
                    h.AriaExpanded(model.menu === thread.id),
                    h.DataAttribute('row-actions', thread.id),
                    h.OnClick(Message.ToggledRowMenu({ threadId: thread.id })),
                  ],
                  ['⋯'],
                ),
              ]),
        ],
      ),
      ...(model.menu === thread.id ? rowMenu(thread, h) : []),
    ],
  )

const hitRow = (model: Model, hit: ThreadSearchHit, inputs: Inputs, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    hit.thread.id,
    [h.Class(classes(rowClass, styles.row)), h.DataAttribute('active', hit.thread.id === inputs.activeId ? 'true' : 'false')],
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

const projectSection = (model: Model, group: ThreadProjectGroup, inputs: Inputs, h: HtmlBuilder<Message>) => {
  const key = group.key === '' ? 'none' : group.key
  return h.keyed('li')(
    `project:${group.key}`,
    [h.Class(styles.group), h.DataAttribute('project', key)],
    [
      h.button(
        [
          h.Type('button'),
          h.Id(`project-${key}`),
          h.Class(styles.groupHeader),
          h.AriaExpanded(!group.collapsed),
          h.AriaControls(`project-rows-${key}`),
          h.OnClick(Message.ToggledProject({ project: group.key })),
        ],
        [
          h.span([h.Class(classes(styles.groupChevron, group.collapsed ? false : styles.groupChevronOpen))], [icon('chevron', h, '2xs')]),
          h.span([h.Class(classes(styles.groupLabel, truncate)), ...(group.key === '' ? [] : [h.Title(group.key)])], [group.label]),
          h.span([h.Class(styles.groupCount)], [String(group.threads.length)]),
        ],
      ),
      ...(group.collapsed
        ? []
        : [
            h.ul(
              [h.Id(`project-rows-${key}`), h.Class(styles.threads)],
              group.threads.map(thread => row(model, thread, inputs, h)),
            ),
          ]),
    ],
  )
}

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
          [h.Id('threads'), h.Class(styles.groups), h.AriaLabel('Search results')],
          model.hits.map(hit => hitRow(model, hit, inputs, h)),
        )
  const threads = [...model.threads].filter(thread => thread.archivedAt === null)
  const groups = ThreadRow.projectGroups(threads, model.collapsed)
  return h.ul(
    [h.Id('threads'), h.Class(styles.groups), h.AriaLabel('Threads')],
    [
      ...groups.map(group => projectSection(model, group, inputs, h)),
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

/** No toast, nothing drawn: an empty `#toast` box would still take a corner over the list. */
const toastView = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const toast = model.toast
  if (toast === null) return []
  return [
    h.div(
      [h.Id('toast'), h.Class(styles.toast), h.Role('status'), h.AriaLive('polite'), h.AriaAtomic(true)],
      [
        h.span([h.Class(styles.toastMessage)], [toast.message]),
        toast.unarchive === undefined
          ? Button.view(
              {
                label: 'Dismiss',
                style: ToastActionStyle,
                onClick: Message.DismissedToast(),
                attributes: { button: [h.Id('toast-dismiss'), h.Class(pressable)] },
              },
              h,
            )
          : Button.view(
              {
                label: 'Undo',
                style: ToastActionStyle,
                onClick: Message.UndoArchive({ threadId: toast.unarchive }),
                attributes: { button: [h.Id('toast-undo'), h.Class(pressable)] },
              },
              h,
            ),
      ],
    ),
  ]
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
      ...toastView(model, h),
    ],
  )
})

export const body: Bundle.Body<Model, Message, void, ThreadListOut, KernelClient, Inputs> = { update, view }
