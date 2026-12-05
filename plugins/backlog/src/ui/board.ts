import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams, PluginUrl } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets, settingsNote, truncate } from '@maocode/web-plugin/design'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PluginUrlState } from '@maocode/web-plugin/url-state'
import { Clock, Context, Effect, Layer, Schema, Stream } from 'effect'
import { BoardView, BoardViews, type Group } from '../board-view.ts'
import {
  backlogCapture,
  backlogComment,
  backlogCreate,
  backlogGet,
  backlogList,
  backlogMove,
  backlogReconcile,
  backlogReorder,
  backlogStart,
  backlogUpdate,
  backlogWatch,
  Column,
  Item,
  ItemDetail,
  Priority,
} from '../contracts.ts'

/**
 * The kanban board (`ui-metadata.ts` `boardPanel`), an Effect UI island the page loads from this plugin's `./ui/board`
 * export, built after Linear's issue views (docs/research/linear-board.md): a board, a list or dshfiles' feed of the same
 * items, grouped by status, priority, assignee, label or parent, ordered by hand or by a property, with every option in
 * the URL. Keyboard first: j/k and arrows move the caret, x picks, Shift extends, s/p/a/l/Shift+E/Shift+D set a property
 * on the picked items, Space peeks. A drag between groups writes what the target group means; within a group it writes
 * the shared manual order. The item peek holds links, spend, comments and activity, and `backlog.watch` reads the board
 * again on every change.
 */

/** The panel kind, which is also the namespace of the board's URL parameters (`?p.backlog.board.group=priority`). */
export const boardKind = 'backlog.board'

/** Every display option and filter is a URL parameter, so a shared link opens the same view of the board. */
export const urlParams = PluginUrl.declare(Object.fromEntries(BoardViews.paramNames.map(name => [name, Schema.optionalKey(Schema.String)])))

/** The view the address bar names; a value this build does not know opens the default. */
export const urlView = (): BoardView => BoardViews.fromParams(PluginUrlState.current({ plugin: boardKind, params: urlParams }))

/** A property menu: what the next pick sets on the picked items (or the caret's item). */
const MenuKind = Schema.Literals(['status', 'priority', 'assignee', 'labels', 'estimate', 'due'])
type MenuKind = typeof MenuKind.Type

/** One field write, the payload a property menu, a shortcut or a drop sends. */
const Change = Schema.Union([
  Schema.TaggedStruct('Move', { status: Schema.String }),
  Schema.TaggedStruct('Priority', { priority: Priority }),
  Schema.TaggedStruct('Assignee', { assignee: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct('Labels', { tags: Schema.Array(Schema.String) }),
  Schema.TaggedStruct('Parent', { parent: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct('Estimate', { estimate: Schema.NullOr(Schema.Number) }),
  Schema.TaggedStruct('Due', { dueOn: Schema.NullOr(Schema.String) }),
])
type Change = typeof Change.Type

const ItemWrite = Schema.Struct({ id: Schema.String, change: Change })
type ItemWrite = typeof ItemWrite.Type

export const BacklogMessage = UiSchema.TaggedEnum({
  /** `item`: the card the panel was opened on (its `item` param), whose sheet the first read opens. */
  Loaded: { columns: Schema.Array(Column), items: Schema.Array(Item), item: Schema.optionalKey(Schema.String), at: Schema.optionalKey(Schema.Number) },
  Failed: { message: Schema.String },
  Selected: { id: Schema.String },
  ClosedSheet: {},
  LoadedDetail: { detail: ItemDetail },
  Moved: { id: Schema.String, status: Schema.String },
  /** A card picked up: it carries the picked items when it is one of them, else itself; `from` is its group. */
  Dragged: { id: Schema.String, from: Schema.String },
  /** The drag ended: `completed` is false when the browser cancelled it, so the card is no longer carried. */
  Dropped: { completed: Schema.Boolean },
  /** A drop on a group (`before` is '' at its end) or on a card (`before` is that card, or the one after it). */
  DroppedOn: { group: Schema.String, before: Schema.String },
  Drafted: { value: Schema.String },
  Created: {},
  CommentDrafted: { value: Schema.String },
  Commented: {},
  Started: { id: Schema.String },
  Reconciled: {},
  /** The display options or a filter changed: the whole next view, written to the URL. */
  Viewed: { view: BoardView },
  UrlViewChanged: { view: BoardView },
  AcceptConfirmed: {},
  AcceptCancelled: {},
  Refresh: {},
  /** The empty board's "Add an item": the caret goes to the new-item field in the header. */
  AddAsked: {},
  AddFocused: {},
  /** A key on the board, its modifiers, whether it was typed into a field, and the card it was pressed on ('' elsewhere). */
  Keyed: { key: Schema.String, shift: Schema.Boolean, mod: Schema.Boolean, alt: Schema.Boolean, editable: Schema.Boolean, at: Schema.String },
  /** A click on a card: Shift extends the pick to it, Cmd/Ctrl toggles it, a plain click peeks it. */
  Clicked: { id: Schema.String, shift: Schema.Boolean, mod: Schema.Boolean },
  Picked: { id: Schema.String },
  ClearedPicks: {},
  MenuOpened: { kind: MenuKind },
  MenuClosed: {},
  MenuTyped: { value: Schema.String },
  /** A menu option: a status, a priority, or what the menu's field holds ('' for its typed text). */
  MenuChose: { value: Schema.String },
  DisplayToggled: {},
  Focused: {},
  /** The feed's capture box: a brain dump drafted, then sent to `backlog.capture`. */
  DumpDrafted: { value: Schema.String },
  Dumped: {},
})
export type BacklogMessage = typeof BacklogMessage.Type

/** The type a dragged card carries, so a group accepts the board's own drags only. */
const dragType = 'application/x-maocode-backlog'

type BacklogReply = typeof BacklogMessage.Type

/** The board read, as one Message: the columns and items, the plugin's off state, or why the read failed. */
const readBoard = (client: Context.Service.Shape<typeof KernelClient>, item = '') =>
  Effect.zip(client.invoke(backlogList, {}), Clock.currentTimeMillis).pipe(
    Effect.map(([board, at]) =>
      BacklogMessage.Loaded(item === '' ? { columns: board.columns, items: board.items, at } : { columns: board.columns, items: board.items, item, at }),
    ),
    Effect.catch(error => Effect.succeed(BacklogMessage.Failed({ message: describeError(error) }))),
  )

/** One write, then the board again (the sheet reloads from the watch); a write failure names its reason. */
const writeThenLoad =
  (client: Context.Service.Shape<typeof KernelClient>) =>
  <A, E>(write: Effect.Effect<A, E>): Effect.Effect<BacklogReply> =>
    write.pipe(
      Effect.andThen(readBoard(client)),
      Effect.catch(error => Effect.succeed<BacklogReply>(BacklogMessage.Failed({ message: describeError(error) }))),
    )

/** Whom an assignee name names: `agent:` ids are agents, anything else a person. */
const principalOf = (id: string) => ({ id, kind: id.startsWith('agent:') ? 'agent' : 'human' })

/** One change as the operation that makes it: a status is a move, every other field an update. */
const changeOne = (client: Context.Service.Shape<typeof KernelClient>, write: ItemWrite) => {
  const change = write.change
  const id = write.id
  if (change._tag === 'Move') return client.invoke(backlogMove, { id, status: change.status })
  if (change._tag === 'Priority') return client.invoke(backlogUpdate, { id, priority: change.priority })
  if (change._tag === 'Assignee') return client.invoke(backlogUpdate, { id, assignee: change.assignee === null ? null : principalOf(change.assignee) })
  if (change._tag === 'Labels') return client.invoke(backlogUpdate, { id, tags: change.tags })
  if (change._tag === 'Parent') return client.invoke(backlogUpdate, { id, parent: change.parent })
  if (change._tag === 'Estimate') return client.invoke(backlogUpdate, { id, estimate: change.estimate })
  return client.invoke(backlogUpdate, { id, dueOn: change.dueOn })
}

export class LoadBoard extends Command.Service<LoadBoard>()('backlog-island/LoadBoard', {
  args: {},
  success: BacklogMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const item = (yield* IslandParams).item ?? ''
      return (): Effect.Effect<BacklogReply> => readBoard(client, item)
    }),
  )
}

export class LoadItem extends Command.Service<LoadItem>()('backlog-island/LoadItem', {
  args: { id: Schema.String },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(backlogGet, { id }).pipe(
          Effect.map(detail => BacklogMessage.LoadedDetail({ detail })),
          Effect.catch(error => Effect.succeed<BacklogReply>(BacklogMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** Done while a review waits asks a person first, in the page dialog: their yes accepts that review with the move. */
export class AskAccept extends Command.Service<AskAccept>()('backlog-island/AskAccept', {
  args: { id: Schema.String, title: Schema.String },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ id, title }: { readonly id: string; readonly title: string }) =>
        askPerson<typeof BacklogMessage.Type>(dialogs, {
          plugin: 'backlog',
          title: 'Accept the review and move to done?',
          body: `b:${id}${title === '' ? '' : ` ${title}`}: its review is accepted with the move.`,
          confirmLabel: 'Accept and move',
          tone: 'primary',
          yes: BacklogMessage.AcceptConfirmed(),
          no: BacklogMessage.AcceptCancelled(),
          busy: message => BacklogMessage.Failed({ message }),
        })
    }),
  )
}

export class MoveItem extends Command.Service<MoveItem>()('backlog-island/MoveItem', {
  args: { id: Schema.String, status: Schema.String, acceptReview: Schema.Boolean },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, status, acceptReview }: { readonly id: string; readonly status: string; readonly acceptReview: boolean }) =>
        writeThenLoad(client)(client.invoke(backlogMove, acceptReview ? { id, status, acceptReview } : { id, status }))
    }),
  )
}

export class CreateItem extends Command.Service<CreateItem>()('backlog-island/CreateItem', {
  args: { title: Schema.String },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ title }: { readonly title: string }) => writeThenLoad(client)(client.invoke(backlogCreate, { title, status: 'todo' }))
    }),
  )
}

class CommentItem extends Command.Service<CommentItem>()('backlog-island/CommentItem', {
  args: { id: Schema.String, body: Schema.String },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, body }: { readonly id: string; readonly body: string }) => writeThenLoad(client)(client.invoke(backlogComment, { id, body }))
    }),
  )
}

class StartItem extends Command.Service<StartItem>()('backlog-island/StartItem', {
  args: { id: Schema.String },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) => writeThenLoad(client)(client.invoke(backlogStart, { id }))
    }),
  )
}

class ReconcileBoard extends Command.Service<ReconcileBoard>()('backlog-island/ReconcileBoard', {
  args: {},
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () => writeThenLoad(client)(client.invoke(backlogReconcile, {}))
    }),
  )
}

/**
 * Field writes on several items, then the manual order when a drop placed them, then the board again: what a property
 * menu, a shortcut on a pick, or a drop sends. The writes run one after another, so a refusal names the item it stopped at.
 */
export class WriteItems extends Command.Service<WriteItems>()('backlog-island/WriteItems', {
  args: { writes: Schema.Array(ItemWrite), reorder: Schema.NullOr(Schema.Struct({ ids: Schema.Array(Schema.String), after: Schema.NullOr(Schema.String) })) },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (args: {
        readonly writes: ReadonlyArray<ItemWrite>
        readonly reorder: { readonly ids: ReadonlyArray<string>; readonly after: string | null } | null
      }) =>
        writeThenLoad(client)(
          Effect.gen(function* () {
            yield* Effect.forEach(args.writes, write => changeOne(client, write), { discard: true })
            if (args.reorder !== null) yield* client.invoke(backlogReorder, { ids: args.reorder.ids, after: args.reorder.after })
          }),
        )
    }),
  )
}

/** A brain dump to the inbox (`backlog.capture`): one item per list entry, triaged when the board says so. */
export class CaptureItems extends Command.Service<CaptureItems>()('backlog-island/CaptureItems', {
  args: { text: Schema.String },
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ text }: { readonly text: string }) => writeThenLoad(client)(client.invoke(backlogCapture, { text }))
    }),
  )
}

type BacklogService = LoadBoard | LoadItem | MoveItem | CreateItem | CommentItem | StartItem | ReconcileBoard | AskAccept | WriteItems | CaptureItems

const field = {
  boxSizing: 'border-box',
  minHeight: '32px',
  paddingBlock: 0.5,
  paddingInline: 1,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  _focus: { borderColor: 'border-strong' },
  phone: { minHeight: '44px' },
} as const

const styles = {
  /** The panel's whole body: the board fills its tab and scrolls its groups, never the page. */
  layer: css.class({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden', backgroundColor: 'bg' }),
  frame: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', width: '100%', minWidth: 0, minHeight: 0 }),
  head: css.class({
    containerType: 'inline-size',
    containerName: 'board-head',
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    phone: { paddingInline: 1, rowGap: 1 },
    paneCompact: { paddingInline: 1, rowGap: 1 },
  }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  /** Board, List, Feed: one segmented control, the pressed one raised. */
  layouts: css.class({ display: 'inline-flex', gap: 0.25, padding: 0.25, borderRadius: 'md', backgroundColor: 'bg-muted' }),
  layoutButton: css.class({ '&[aria-pressed="true"]': { backgroundColor: 'bg-raised', borderColor: 'border' } }),
  /**
   * The title, the layouts and the tools on one line; the capture under them. In a side dock (the header's own width, not
   * the viewport's: Activity's narrow layout) the tools take their own line, the filter first, so no row wraps twice.
   */
  bar: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0, flex: '1 1 100%' }),
  tools: css.class({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 1,
    marginLeft: 'auto',
    minWidth: 0,
    phone: { marginLeft: 0, flex: '1 1 100%' },
    '@container board-head (max-width: 560px)': { marginLeft: 0, flex: '1 1 100%' },
  }),
  create: css.class({ display: 'flex', gap: 1, minWidth: 0, flex: '1 1 16rem', phone: { flexBasis: '100%' } }),
  input: css.class(field, { minWidth: 0, flex: '1 1 auto' }),
  search: css.class(field, {
    width: '12rem',
    minWidth: 0,
    phone: { flex: '1 1 auto', width: 'auto' },
    '@container board-head (max-width: 560px)': { flex: '1 1 8rem', width: 'auto' },
  }),
  /** Display options and the property menu: a quiet strip under the header, never a modal over the board. */
  strip: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 1,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-raised',
    fontSize: 'sm',
    phone: { paddingInline: 1 },
  }),
  check: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'fg-muted', cursor: 'pointer', phone: { minHeight: '44px' } }),
  stripLabel: css.class({ color: 'fg-muted', fontWeight: 'medium' }),
  options: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5 }),
  key: css.class({ color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs' }),
  body: css.class({ position: 'relative', display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0 }),
  columns: css.class({
    display: 'flex',
    gap: 1.5,
    flex: '1 1 auto',
    minWidth: 0,
    padding: 2,
    overflowX: 'auto',
    scrollSnapType: 'x mandatory',
    phone: { padding: 1, gap: 1 },
    paneNarrow: { padding: 1, gap: 1 },
  }),
  column: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    flex: '0 0 272px',
    minHeight: 0,
    padding: 1,
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    scrollSnapAlign: 'start',
    phone: { flexBasis: '85%' },
    paneNarrow: { flexBasis: '85%' },
    '&[data-drop="true"]': { outlineWidth: '1px', outlineStyle: 'dashed', outlineColor: 'border-strong' },
  }),
  columnHead: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg-muted' }),
  /** A count of cards a person can count, and the estimate they add up to: drawn only when there is one. */
  count: css.class({ color: 'fg-subtle', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums', fontWeight: 'normal' }),
  cards: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto', minHeight: '2rem' }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.5,
    width: '100%',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'grab',
    _active: { cursor: 'grabbing' },
    // The page's focus ring stays: a keyboard walk has to see which card it is on (DESIGN.md).
    _focus: { borderColor: 'border-strong' },
    '&[data-caret="true"]': { borderColor: 'border-strong' },
    '&[data-picked="true"]': { backgroundColor: 'accent-subtle', borderColor: 'accent' },
    '&[data-carried="true"]': { opacity: 0.5 },
    phone: { minHeight: '44px' },
  }),
  cardTitle: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }),
  cardMark: css.class({ flex: '0 0 auto', width: '6px', height: '6px', borderRadius: 'px', backgroundColor: 'fg-muted', transform: 'rotate(45deg)' }),
  cardMeta: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono' }),
  /** The list: one scrolling column of sections, each a sticky heading over its rows. */
  list: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, overflowY: 'auto' }),
  section: css.class({
    display: 'flex',
    flexDirection: 'column',
    '&[data-drop="true"]': { outlineWidth: '1px', outlineStyle: 'dashed', outlineColor: 'border-strong' },
  }),
  sectionHead: css.class({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    margin: 0,
    paddingBlock: 0.75,
    paddingInline: 2,
    fontSize: 'sm',
    fontWeight: 'medium',
    color: 'fg-muted',
    backgroundColor: 'bg-muted',
    phone: { paddingInline: 1 },
  }),
  rows: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: '4.5rem 5rem minmax(10rem, 1fr) minmax(0, max-content)',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 2,
    borderWidth: 0,
    borderBottomWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'grab',
    _active: { cursor: 'grabbing' },
    _hover: { backgroundColor: 'bg-muted' },
    _focus: { backgroundColor: 'bg-muted' },
    '&[data-picked="true"]': { backgroundColor: 'accent-subtle' },
    '&[data-carried="true"]': { opacity: 0.5 },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)', rowGap: 0.25, minHeight: '44px', paddingBlock: 0.75, paddingInline: 1 },
  }),
  rowMeta: css.class({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 1,
    minWidth: 0,
    overflow: 'hidden',
    color: 'fg-muted',
    fontSize: 'xs',
    fontFamily: 'mono',
    whiteSpace: 'nowrap',
    phone: { justifyContent: 'flex-start', flexWrap: 'wrap' },
  }),
  rowLead: css.class({ color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono', phone: { display: 'none' } }),
  /** The feed: its list scrolls and the capture box stays under it. */
  feed: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0 }),
  capture: css.class({
    display: 'flex',
    alignItems: 'flex-end',
    gap: 1,
    padding: 1.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    backgroundColor: 'bg-raised',
    phone: { padding: 1 },
  }),
  dump: css.class(field, { flex: '1 1 auto', minWidth: 0, minHeight: '64px', paddingBlock: 1, resize: 'vertical', lineHeight: 'normal' }),
  emptyBoard: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, alignSelf: 'flex-start', minWidth: '12rem', padding: 1 }),
  sheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    flex: '0 0 380px',
    padding: 2,
    overflowY: 'auto',
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
    backgroundColor: 'bg-raised',
    phone: { position: 'absolute', inset: 0, flexBasis: 'auto', borderLeftWidth: 0, padding: 1.5 },
  }),
  sheetHead: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }),
  /** The item's own title, wrapped rather than clipped: a long name never pans the board sideways. */
  sheetTitle: css.class({ margin: 0, marginRight: 'auto', minWidth: 0, fontSize: 'lg', fontWeight: 'semibold', overflowWrap: 'anywhere' }),
  label: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, fontSize: 'xs', color: 'fg-muted' }),
  props: css.class({ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 2, rowGap: 0.5, margin: 0, fontSize: 'sm' }),
  sheetSection: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, fontSize: 'sm' }),
  subhead: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  plain: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  note: css.class({ margin: 0, padding: 1, borderRadius: 'md', backgroundColor: 'bg-muted', fontSize: 'sm' }),
  text: css.class({ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 'sm' }),
  muted: css.class({ color: 'fg-muted', overflowWrap: 'anywhere', fontSize: 'xs' }),
  actions: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap' }),
}

const BacklogModel = Schema.Struct({
  available: Schema.Literals(['loading', 'on', 'failed']),
  columns: Schema.Array(Column),
  items: Schema.Array(Item),
  /** When the board was read: the feed's Today and Yesterday are relative to it. */
  readAt: Schema.Number,
  /** Layout, grouping, ordering, display properties and filters. The URL is its home (`urlParams`). */
  view: BoardView,
  /** The item the keyboard is on ('' before the first move). */
  caret: Schema.String,
  /** The items a property menu or a drag acts on, in the order they were picked. */
  picked: Schema.Array(Schema.String),
  /** The item the peek shows; '' when closed. */
  selected: Schema.String,
  /** The panel's `item` param was shown: it opens the sheet once per mount, not on every read after. */
  opened: Schema.Boolean,
  detail: Schema.NullOr(ItemDetail),
  /** The items a drag carries, and the group it started in: the groups outline while it is set. */
  dragging: Schema.Array(Schema.String),
  dragFrom: Schema.String,
  draft: Schema.String,
  comment: Schema.String,
  /** A write the board waits for: the controls that would send another stay disabled. */
  busy: Schema.Boolean,
  error: Schema.String,
  /** A move to done of an item whose review is pending, waiting for the person to accept that review. */
  confirming: Schema.NullOr(Schema.Struct({ id: Schema.String, status: Schema.String })),
  menu: Schema.NullOr(MenuKind),
  menuText: Schema.String,
  /** The display options strip is open. */
  display: Schema.Boolean,
  /** The feed's capture box. */
  dump: Schema.String,
})

type BacklogModel = typeof BacklogModel.Type

/** A step the board takes: the Model it holds, and the Commands it runs. */
interface BoardStep {
  readonly model: BacklogModel
  readonly commands: ReadonlyArray<Command.Command<BacklogMessage, BacklogService>>
}

interface BoardSetter {
  set(model: BacklogModel): Component.Step<BacklogModel, BacklogMessage, IslandEvents, any, any>
}

const step = (apply: BoardSetter, next: BoardStep): Component.Step<BacklogModel, BacklogMessage, IslandEvents, any, any> =>
  apply.set(next.model).run(...next.commands)

const stay = (model: BacklogModel): BoardStep => ({ model, commands: [] })

/** Done while the item's review waits for a decision asks first: the move accepts that review (`acceptReview`). */
/** Done while its review waits: only a person's accept moves it, so the board asks first. */
const reviewPending = (board: BacklogModel, id: string, status: string) =>
  board.columns.find(column => column.id === status)?.category === 'done' && board.items.find(each => each.id === id)?.attention === 'review'

const moveOrConfirm = (board: BacklogModel, id: string, status: string): BoardStep => {
  const pending = reviewPending(board, id, status)
  return pending
    ? {
        model: { ...board, dragging: [], confirming: { id, status } },
        commands: [AskAccept.make({ id, title: board.items.find(each => each.id === id)?.title ?? '' })],
      }
    : { model: { ...board, busy: true, dragging: [], confirming: null }, commands: [MoveItem.make({ id, status, acceptReview: false })] }
}

/** Several writes and an optional reorder, as one Command; a lone move keeps the done-while-in-review question. */
const writeAll = (board: BacklogModel, writes: ReadonlyArray<ItemWrite>, reorder: { ids: ReadonlyArray<string>; after: string | null } | null): BoardStep => {
  const only = writes[0]
  // A drag on a manually ordered board carries a reorder too; the review question still comes first (the card then lands
  // at the column's end), or the write is refused for the accept it never asked for.
  if (writes.length === 1 && only !== undefined && only.change._tag === 'Move' && (reorder === null || reviewPending(board, only.id, only.change.status)))
    return moveOrConfirm(board, only.id, only.change.status)
  if (writes.length === 0 && reorder === null) return stay({ ...board, dragging: [] })
  return { model: { ...board, busy: true, dragging: [], menu: null, menuText: '' }, commands: [WriteItems.make({ writes: [...writes], reorder })] }
}

/** What the board draws now: the groups of the board and list layouts. */
const groupsOf = (board: BacklogModel) => BoardViews.groups(board.view, board.columns, board.items)

/** Every drawn item id, top to bottom then left to right, once. */
const shownIds = (board: BacklogModel) => [...new Set(groupsOf(board).flatMap(group => group.items.map(item => item.id)))]

/** What a menu or shortcut acts on: the picked items, else the caret's. */
const targets = (board: BacklogModel) => (board.picked.length > 0 ? board.picked : board.caret === '' ? [] : [board.caret])

/**
 * The button that carries one card or row, named after its item: the update focuses the caret's, so the keyboard moves
 * through the refs of this board instance and never a document selector.
 */
const cardRef = (id: string) => Html.ref(`BacklogCard-${id}`, 'button')

/** The empty board's one action, and `c`: the caret goes to the new-item field, so typing adds an item. */
const NewItemField = Html.ref('NewItemField', 'input')
const MenuField = Html.ref('BacklogMenuField', 'input')

const focusCard = (id: string) => HtmlCommand.focus(cardRef(id), () => BacklogMessage.Focused())

/** The caret moves to `id` and takes the focus; with `extend`, the pick grows to it (Shift, as in Linear). */
const caretTo = (board: BacklogModel, id: string | undefined, extend: boolean): BoardStep => {
  if (id === undefined) return stay(board)
  const from = board.caret
  const picked = extend ? [...new Set([...board.picked, ...(from === '' ? [] : [from]), id])] : board.picked
  return { model: { ...board, caret: id, picked }, commands: [focusCard(id)] }
}

const toggled = (list: ReadonlyArray<string>, id: string) => (list.includes(id) ? list.filter(each => each !== id) : [...list, id])

/** A digit in an open menu: the nth column for status (1-based), Linear's 0–4 for priority. */
const digitChoice = (board: BacklogModel, digit: number): string | undefined => {
  if (board.menu === 'status') return board.columns[digit - 1]?.id
  if (board.menu === 'priority') return BoardViews.priorityKeys[digit]
  return undefined
}

const dueDay = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u

/** A menu's pick as the writes it makes on every target, or the reason it makes none. */
const menuWrites = (board: BacklogModel, value: string): ReadonlyArray<ItemWrite> | string => {
  const ids = targets(board)
  const typed = board.menuText.trim()
  const each = (change: Change) => ids.map(id => ({ id, change }))
  if (board.menu === 'status') return each({ _tag: 'Move', status: value })
  if (board.menu === 'priority') {
    const priority = BoardViews.priorities.find(known => known === value)
    return priority === undefined ? [] : each({ _tag: 'Priority', priority })
  }
  if (board.menu === 'assignee') return each({ _tag: 'Assignee', assignee: typed === '' ? null : typed })
  if (board.menu === 'estimate') {
    if (typed === '') return each({ _tag: 'Estimate', estimate: null })
    const points = Number(typed)
    return Number.isInteger(points) && points >= 0 && points <= 100
      ? each({ _tag: 'Estimate', estimate: points })
      : 'an estimate is a whole number of points, 0 to 100'
  }
  if (board.menu === 'due') return typed === '' || dueDay.test(typed) ? each({ _tag: 'Due', dueOn: typed === '' ? null : typed }) : 'a due day is YYYY-MM-DD'
  if (board.menu !== 'labels' || typed === '') return []
  // A label toggles, as in Linear: on every target when one lacks it, off every target when all carry it.
  const items = board.items.filter(item => ids.includes(item.id))
  const all = items.every(item => item.tags.includes(typed))
  return items.map(item => ({
    id: item.id,
    change: { _tag: 'Labels', tags: all ? item.tags.filter(tag => tag !== typed) : [...item.tags.filter(tag => tag !== typed), typed] },
  }))
}

const chooseFromMenu = (board: BacklogModel, value: string): BoardStep => {
  const writes = menuWrites(board, value)
  if (typeof writes === 'string') return stay({ ...board, error: writes })
  return writeAll({ ...board, menu: null, menuText: '', error: '' }, writes, null)
}

/** A drop: what the target group means for each carried item, then where the manual order puts them. */
const dropOn = (board: BacklogModel, to: string, before: string): BoardStep => {
  const moving = board.dragging
  if (moving.length === 0) return stay(board)
  const writes = board.items
    .filter(item => moving.includes(item.id))
    .flatMap(item => {
      const write = BoardViews.dropWrite({ group: board.view.group, item, from: board.dragFrom, to })
      return write._tag === 'Nothing' ? [] : [{ id: item.id, change: write }]
    })
  const group = groupsOf(board).find(each => each.key === to)
  const index = group === undefined ? -1 : before === '' ? group.items.length : group.items.findIndex(item => item.id === before)
  const reorder =
    board.view.order === 'manual' && group !== undefined && index !== -1 ? { ids: moving, after: BoardViews.anchorBefore(group, index, moving) } : null
  return writeAll({ ...board, dragFrom: '' }, writes, reorder)
}

/** Alt+Shift+↑/↓: the targets to the top or the bottom of the caret's group (Linear's board shortcut). */
const toEdge = (board: BacklogModel, edge: 'top' | 'bottom'): BoardStep => {
  const ids = targets(board)
  const group = groupsOf(board).find(each => each.items.some(item => item.id === board.caret))
  if (board.view.order !== 'manual' || group === undefined || ids.length === 0) return stay(board)
  return writeAll(board, [], { ids, after: BoardViews.anchorBefore(group, edge === 'top' ? 0 : group.items.length, ids) })
}

const writeView = (board: BacklogModel, view: BoardView): BoardStep => {
  PluginUrlState.write({ plugin: boardKind, values: BoardViews.toParams(view) })
  return stay({ ...board, view })
}

const vertical = new Map<string, 'up' | 'down'>([
  ['ArrowDown', 'down'],
  ['j', 'down'],
  ['J', 'down'],
  ['ArrowUp', 'up'],
  ['k', 'up'],
  ['K', 'up'],
])
const horizontal = new Map<string, 'left' | 'right'>([
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right'],
])

/** The keys the board answers, Linear's set (docs/research/linear-board.md L8); anything else is left to the page. */
const onKey = (current: BacklogModel, key: { key: string; shift: boolean; mod: boolean; alt: boolean; editable: boolean; at: string }): BoardStep => {
  const board = key.at === '' || key.at === current.caret ? current : { ...current, caret: key.at }
  if (key.key === 'Escape') {
    if (board.menu !== null) return stay({ ...board, menu: null, menuText: '' })
    if (board.confirming !== null) return stay({ ...board, confirming: null })
    if (board.selected !== '') return stay({ ...board, selected: '', detail: null })
    return stay({ ...board, picked: [] })
  }
  if (key.editable) return stay(board)
  if (board.menu !== null && /^\d$/u.test(key.key)) {
    const choice = digitChoice(board, Number(key.key))
    return choice === undefined ? stay(board) : chooseFromMenu(board, choice)
  }
  const list = board.view.layout !== 'board'
  const direction = vertical.get(key.key)
  if (direction !== undefined) {
    if (key.alt && key.shift) return toEdge(board, direction === 'up' ? 'top' : 'bottom')
    const groups = groupsOf(board)
    const next = list ? BoardViews.neighbourInList(groups, board.caret, direction) : BoardViews.neighbourIn(groups, board.caret, direction)
    return caretTo(board, next, key.shift)
  }
  const sideways = horizontal.get(key.key)
  if (sideways !== undefined && !list) {
    // Shift+←/→ on a status board moves the caret's item one column, the board's keyboard move.
    if (key.shift && board.view.group === 'status') {
      const item = board.items.find(each => each.id === board.caret)
      const index = board.columns.findIndex(column => column.id === item?.status)
      const status = index === -1 ? undefined : board.columns[index + (sideways === 'left' ? -1 : 1)]?.id
      return item === undefined || status === undefined ? stay(board) : moveOrConfirm(board, item.id, status)
    }
    return caretTo(board, BoardViews.neighbourIn(groupsOf(board), board.caret, sideways), false)
  }
  if (key.mod && key.key.toLowerCase() === 'a') return stay({ ...board, picked: shownIds(board) })
  if (key.mod && key.key.toLowerCase() === 'b') return writeView(board, { ...board.view, layout: board.view.layout === 'board' ? 'list' : 'board' })
  if (key.mod || key.alt) return stay(board)
  if (key.key.toLowerCase() === 'x') return board.caret === '' ? stay(board) : stay({ ...board, picked: toggled(board.picked, board.caret) })
  if (key.key === ' ') return board.caret === '' ? stay(board) : peek(board, board.selected === board.caret ? '' : board.caret)
  if (key.key === 'Enter') return board.caret === '' ? stay(board) : peek(board, board.caret)
  if (key.key === 'V') return stay({ ...board, display: !board.display })
  const menu = menuKeys.get(key.key)
  if (menu !== undefined) return openMenu(board, menu)
  if (key.key === 'c') return { model: board, commands: [HtmlCommand.focus(NewItemField, () => BacklogMessage.Focused())] }
  return stay(board)
}

const menuKeys = new Map<string, MenuKind>([
  ['s', 'status'],
  ['p', 'priority'],
  ['a', 'assignee'],
  ['l', 'labels'],
  ['E', 'estimate'],
  ['D', 'due'],
])

const peek = (board: BacklogModel, id: string): BoardStep =>
  id === ''
    ? stay({ ...board, selected: '', detail: null })
    : { model: { ...board, selected: id, detail: null, comment: '' }, commands: [LoadItem.make({ id })] }

/** A property menu opens on the targets; one that takes text focuses its field. */
const openMenu = (board: BacklogModel, menu: MenuKind): BoardStep => {
  if (targets(board).length === 0) return stay({ ...board, error: 'pick an item first: j/k move, x picks' })
  const first = board.items.find(item => item.id === targets(board)[0])
  const prefill = {
    status: '',
    priority: '',
    assignee: first?.assignee?.id ?? '',
    labels: '',
    estimate: first?.estimate === null || first?.estimate === undefined ? '' : String(first.estimate),
    due: first?.dueOn ?? '',
  }[menu]
  const opened = { ...board, menu, menuText: prefill, error: '' }
  return menu === 'status' || menu === 'priority' ? stay(opened) : { model: opened, commands: [HtmlCommand.focus(MenuField, () => BacklogMessage.Focused())] }
}

/** A click: Shift picks the range from the caret, Cmd/Ctrl toggles one, a plain click moves the caret and peeks. */
const onClick = (board: BacklogModel, click: { id: string; shift: boolean; mod: boolean }): BoardStep => {
  if (click.mod) return stay({ ...board, caret: click.id, picked: toggled(board.picked, click.id) })
  if (click.shift && board.caret !== '') {
    const ids = shownIds(board)
    const [from, to] = [ids.indexOf(board.caret), ids.indexOf(click.id)].toSorted((left, right) => left - right)
    return stay({ ...board, caret: click.id, picked: [...new Set([...board.picked, ...ids.slice(from, (to ?? from ?? 0) + 1)])] })
  }
  return peek({ ...board, caret: click.id, picked: [] }, click.id)
}

/** What the board's view helpers draw with: the panel's element vocabulary, and the Model they read. */
interface Board {
  readonly h: Html.H<BacklogMessage>
  readonly model: BacklogModel
}

const cost = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`

const shows = (model: BacklogModel, property: (typeof BoardViews.properties)[number]) => model.view.props.includes(property)

/** The facts a card or row carries beside its title, the ones the display options keep, in Linear's order. */
const facts = (model: BacklogModel, item: Item): ReadonlyArray<string> => {
  const progress = BoardViews.subProgress(model.columns, model.items, item.id)
  return [
    ...(shows(model, 'id') ? [`b:${item.id}`] : []),
    // The mark is a shape; the word says what it means, so the state is never carried by color alone.
    ...(item.attention === 'none' ? [] : [`needs ${item.attention}`]),
    ...(shows(model, 'priority') && item.priority !== 'none' ? [item.priority] : []),
    ...(shows(model, 'assignee') && item.assignee !== null ? [`@${item.assignee.id}`] : []),
    ...(shows(model, 'labels') ? item.tags.map(tag => `#${tag}`) : []),
    ...(shows(model, 'estimate') && item.estimate !== null ? [`${item.estimate} pt`] : []),
    ...(shows(model, 'due') && item.dueOn !== null ? [`due ${item.dueOn}`] : []),
    ...(shows(model, 'subs') && progress.total > 0 ? [`${progress.done}/${progress.total} sub`] : []),
    ...(item.claim === null ? [] : [`claimed by ${item.claim.holder.id}`]),
    ...(item.external === null ? [] : [item.external.key]),
  ]
}

/** Keys that reach the board's update: the ones it answers; any other keeps its default (typing, tabbing, scrolling). */
const answered = new Set([
  'Escape',
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'j',
  'J',
  'k',
  'K',
  'x',
  'X',
  ' ',
  'Enter',
  'V',
  's',
  'p',
  'a',
  'A',
  'l',
  'E',
  'D',
  'c',
  'b',
  'B',
])

/** A key as the board's Message, or nothing when the board leaves it to the page. */
const keyHandler =
  (model: BacklogModel, at: string) =>
  ({ key, shift, ctrl, meta, alt, editable }: Html.KeyPayload): BacklogMessage | undefined => {
    const digit = model.menu !== null && /^\d$/u.test(key)
    if (!answered.has(key) && !digit) return undefined
    if (editable && key !== 'Escape') return undefined
    if (key === 'Escape' && model.menu === null && model.confirming === null && model.selected === '' && model.picked.length === 0) return undefined
    return BacklogMessage.Keyed({ key, shift, mod: meta || ctrl, alt, editable, at })
  }

const cardLabel = (item: Item) =>
  `b:${item.id} ${item.title}, ${item.status}${item.attention === 'none' ? '' : `, needs ${item.attention}`}. j and k move between items, x picks, s sets the status.`

/** One item as a pressable, draggable, droppable button: a board card or a list row. */
const itemButton = ({ h, model }: Board, item: Item, group: Group, after: string, shape: 'card' | 'row') =>
  h.li
    .key(`${group.key}-${item.id}`)
    .dropTarget({ accepts: [dragType], dropEffect: 'move' })
    .on('drop', ({ y, height }) => BacklogMessage.DroppedOn({ group: group.key, before: y < height / 2 ? item.id : after }))
    .children(
      h.button
        .attr('id', `backlog-card-${item.id}`)
        .class(shape === 'card' ? styles.card : styles.row)
        .ref(cardRef(item.id))
        .draggable({ [dragType]: item.id }, { effectAllowed: 'move' })
        .on('dragstart', () => BacklogMessage.Dragged({ id: item.id, from: group.key }))
        .on('dragend', ({ dropped }) => BacklogMessage.Dropped({ completed: dropped }))
        .on('click', ({ shift, meta, ctrl }) => BacklogMessage.Clicked({ id: item.id, shift, mod: meta || ctrl }))
        // A key on a focused card acts on that card, whichever way the focus got there (Tab, a click, the caret).
        .on('keydown', keyHandler(model, item.id), { preventDefault: true })
        .attr('data-selected', String(item.id === model.selected))
        .attr('data-caret', String(item.id === model.caret))
        .attr('data-picked', String(model.picked.includes(item.id)))
        .attr('data-carried', String(model.dragging.includes(item.id)))
        .attr('aria-pressed', String(model.picked.includes(item.id)))
        .attr('aria-label', cardLabel(item))
        .children(
          ...(shape === 'row'
            ? [h.span.class(styles.rowLead).children(shows(model, 'id') ? `b:${item.id}` : ''), h.span.class(styles.rowLead).children(item.status)]
            : []),
          h.span
            .class(styles.cardTitle)
            .children(
              ...(item.attention === 'none' ? [] : [h.span.class(styles.cardMark).attr('data-mark', 'attention').attr('aria-hidden', 'true').children()]),
              h.span.class(truncate).children(item.title),
            ),
          h.span
            .class(shape === 'card' ? styles.cardMeta : styles.rowMeta)
            .children(
              ...(shape === 'row' ? facts(model, item).filter(fact => fact !== `b:${item.id}`) : facts(model, item)).map(fact => h.span.children(fact)),
            ),
        ),
    )

const groupHead = (h: Html.H<BacklogMessage>, group: Group, className: string) =>
  h.h3
    .class(className)
    .children(
      group.title,
      ...(group.items.length === 0 ? [] : [h.span.class(styles.count).children(String(group.items.length))]),
      ...(group.estimate === 0 ? [] : [h.span.class(styles.count).children(`${group.estimate} pt`)]),
    )

const column = (board: Board, group: Group) =>
  board.h.section
    .key(group.key)
    .attr('id', `backlog-column-${group.key}`)
    .class(styles.column)
    .dropTarget({ accepts: [dragType], dropEffect: 'move' })
    .on('drop', () => BacklogMessage.DroppedOn({ group: group.key, before: '' }))
    .attr('data-drop', String(board.model.dragging.length > 0))
    .attr('aria-label', `${group.title}, ${group.items.length} items`)
    .children(
      groupHead(board.h, group, styles.columnHead),
      board.h.ul.class(styles.cards).children(...group.items.map((item, index) => itemButton(board, item, group, group.items[index + 1]?.id ?? '', 'card'))),
    )

const listSection = (board: Board, group: Group) =>
  board.h.section
    .key(group.key)
    .attr('id', `backlog-column-${group.key}`)
    .class(styles.section)
    .dropTarget({ accepts: [dragType], dropEffect: 'move' })
    .on('drop', () => BacklogMessage.DroppedOn({ group: group.key, before: '' }))
    .attr('data-drop', String(board.model.dragging.length > 0))
    .attr('aria-label', `${group.title}, ${group.items.length} items`)
    .children(
      groupHead(board.h, group, styles.sectionHead),
      board.h.ul.class(styles.rows).children(...group.items.map((item, index) => itemButton(board, item, group, group.items[index + 1]?.id ?? '', 'row'))),
    )

/**
 * dshfiles' feed: by last activity under Today, Yesterday, This week, Earlier, and the capture box pinned under it, where
 * a pasted list becomes one inbox item per line. Cmd/Ctrl+Enter sends; Enter breaks the line, as a brain dump needs.
 */
const feed = (board: Board) => {
  const items = [...new Map(groupsOf(board.model).flatMap(group => group.items.map(item => [item.id, item] as const))).values()]
  return board.h.div.class(styles.feed).children(
    board.h.div
      .key('feed-list')
      .class(styles.list)
      .children(
        ...BoardViews.feed(items, board.model.readAt).map(section =>
          listSection(board, { key: `feed-${section.title}`, title: section.title, items: section.items, estimate: 0 }),
        ),
      ),
    board.h.form
      .key('feed-capture')
      .attr('id', 'backlog-capture')
      .class(styles.capture)
      .on('submit', () => BacklogMessage.Dumped())
      .children(
        board.h.textarea
          .attr('id', 'backlog-dump')
          .class(styles.dump)
          .attr('rows', '3')
          .attr('placeholder', 'Brain dump: one line per item, bug: !1 #tag')
          .attr('aria-label', 'Capture items')
          .value(board.model.dump)
          .on('input', ({ value }) => BacklogMessage.DumpDrafted({ value }))
          .on('keydown', ({ key, meta, ctrl }) => (key === 'Enter' && (meta || ctrl) ? BacklogMessage.Dumped() : undefined), { preventDefault: true }),
        Button(board.h, { props: { type: 'submit' }, onPress: BacklogMessage.Dumped() })
          .attr('id', 'backlog-capture-send')
          .class(buttonClasses.primarySm)
          .children('Capture'),
      ),
  )
}

const checkbox = (h: Html.H<BacklogMessage>, options: { id: string; label: string; checked: boolean; toggle: BacklogMessage }) =>
  h.label
    .class(styles.check)
    .attr('for', options.id)
    .children(
      h.input
        .attr('id', options.id)
        .attr('type', 'checkbox')
        .checked(options.checked)
        .on('change', () => options.toggle),
      options.label,
    )

const propertyNames = {
  id: 'ID',
  priority: 'Priority',
  assignee: 'Assignee',
  labels: 'Labels',
  estimate: 'Estimate',
  due: 'Due',
  subs: 'Progress',
} satisfies Readonly<Record<(typeof BoardViews.properties)[number], string>>

/** Linear's display options: grouping, ordering, empty groups, sub-items, and the properties a card shows. */
const displayStrip = ({ h, model }: Board) => {
  const view = model.view
  const set = (next: Partial<BoardView>) => BacklogMessage.Viewed({ view: { ...view, ...next } })
  return h.div
    .key('display')
    .attr('id', 'backlog-display')
    .class(styles.strip)
    .attr('role', 'group')
    .attr('aria-label', 'Display options')
    .children(
      SelectField(h, {
        key: 'backlog-group',
        props: { id: 'backlog-group', label: 'Group by', value: view.group, options: BoardViews.groupings.map(value => ({ value, label: `Group: ${value}` })) },
        onEmit: { Changed: ({ value }) => set({ group: BoardViews.groupings.find(known => known === value) ?? view.group }) },
      }),
      SelectField(h, {
        key: 'backlog-order',
        props: { id: 'backlog-order', label: 'Order by', value: view.order, options: BoardViews.orderings.map(value => ({ value, label: `Order: ${value}` })) },
        onEmit: { Changed: ({ value }) => set({ order: BoardViews.orderings.find(known => known === value) ?? view.order }) },
      }),
      checkbox(h, { id: 'backlog-desc', label: 'Reverse', checked: view.desc, toggle: set({ desc: !view.desc }) }),
      checkbox(h, { id: 'backlog-empty-groups', label: 'Empty groups', checked: view.empty, toggle: set({ empty: !view.empty }) }),
      checkbox(h, { id: 'backlog-subs', label: 'Sub-items', checked: view.subs, toggle: set({ subs: !view.subs }) }),
      checkbox(h, { id: 'backlog-attention', label: 'Needs attention', checked: view.attention, toggle: set({ attention: !view.attention }) }),
      h.span.class(styles.stripLabel).children('Show'),
      ...BoardViews.properties.map(property =>
        checkbox(h, {
          id: `backlog-prop-${property}`,
          label: propertyNames[property],
          checked: view.props.includes(property),
          toggle: set({ props: BoardViews.properties.filter(each => (each === property ? !view.props.includes(each) : view.props.includes(each))) }),
        }),
      ),
    )
}

const menuKinds = MenuKind.literals

const menuTitles = {
  status: 'Status',
  priority: 'Priority',
  assignee: 'Assignee',
  labels: 'Toggle label',
  estimate: 'Estimate (points)',
  due: 'Due day',
} satisfies Readonly<Record<MenuKind, string>>
const menuHints = {
  status: '',
  priority: '',
  assignee: 'name, or empty to unassign',
  labels: 'label',
  estimate: 'points, or empty to clear',
  due: 'YYYY-MM-DD, or empty to clear',
} satisfies Readonly<Record<MenuKind, string>>

/** The picked items, and the menu a key or a button opened: options with their digit, or one field. */
const pickStrip = ({ h, model }: Board) => {
  const count = targets(model).length
  const menu = model.menu
  const optionButton = (value: string, label: string, digit: number) =>
    Button(h, { props: { type: 'button' }, onPress: BacklogMessage.MenuChose({ value }) })
      .attr('id', `backlog-menu-${value}`)
      .class(buttonClasses.secondarySm)
      .children(h.span.class(styles.key).children(String(digit)), ` ${label}`)
  const menuBody = () => {
    if (menu === null)
      return menuKinds.map(kind =>
        Button(h, { props: { type: 'button' }, onPress: BacklogMessage.MenuOpened({ kind }) })
          .attr('id', `backlog-set-${kind}`)
          .class(buttonClasses.ghostSm)
          .children(menuTitles[kind]),
      )
    if (menu === 'status') return model.columns.map((column, index) => optionButton(column.id, column.name, index + 1))
    if (menu === 'priority') return BoardViews.priorityKeys.map((priority, index) => optionButton(priority, priority, index))
    return [
      h.form
        .class(styles.create)
        .on('submit', () => BacklogMessage.MenuChose({ value: '' }))
        .children(
          h.input
            .attr('id', 'backlog-menu-field')
            .class(styles.input)
            .ref(MenuField)
            .value(model.menuText)
            .attr('placeholder', menuHints[menu])
            .attr('aria-label', menuTitles[menu])
            .on('input', ({ value }) => BacklogMessage.MenuTyped({ value })),
          Button(h, { props: { type: 'submit' }, onPress: BacklogMessage.MenuChose({ value: '' }) })
            .attr('id', 'backlog-menu-apply')
            .class(buttonClasses.primarySm)
            .children('Apply'),
        ),
    ]
  }
  return h.div
    .key('picks')
    .attr('id', 'backlog-picks')
    .class(classes(styles.strip, phoneTargets))
    .attr('role', 'group')
    .attr('aria-label', menu === null ? `${count} picked` : `${menuTitles[menu]} for ${count} items`)
    .children(
      h.span.class(styles.stripLabel).children(menu === null ? `${model.picked.length} picked` : `${menuTitles[menu]} · ${count}`),
      h.div.class(styles.options).children(...menuBody()),
      Button(h, { props: { type: 'button' }, onPress: menu === null ? BacklogMessage.ClearedPicks() : BacklogMessage.MenuClosed() })
        .attr('id', 'backlog-picks-close')
        .class(buttonClasses.ghostSm)
        .children(menu === null ? 'Clear' : 'Cancel'),
    )
}

const sheet = ({ h, model }: Board) => {
  const detail = model.detail
  if (model.selected === '' || detail === null) return h.div.attr('hidden', '')
  const item = detail.item
  const closed = model.columns.find(column => column.id === item.status)?.category
  const startable = closed !== 'done' && closed !== 'dropped' && closed !== 'review' && item.claim === null
  const progress = BoardViews.subProgress(model.columns, model.items, item.id)
  const parent = item.parent === null ? undefined : model.items.find(each => each.id === item.parent)
  const property = (name: string, value: string) => [h.dt.class(styles.muted).children(name), h.dd.attr('style', 'margin:0').children(value)]
  return h.aside
    .attr('id', 'backlog-sheet')
    .class(classes(styles.sheet, phoneTargets))
    .attr('aria-label', `Item b:${item.id}`)
    .children(
      h.div.class(styles.sheetHead).children(
        h.h3.class(styles.sheetTitle).children(item.title),
        Button(h, { props: { type: 'button' }, onPress: BacklogMessage.ClosedSheet() })
          .attr('id', 'backlog-sheet-close')
          .class(buttonClasses.icon)
          .attr('aria-label', 'Close item')
          .children('×'),
      ),
      h.span.class(styles.muted).children(`b:${item.id} · ${item.createdBy.id}${item.external === null ? '' : ` · ${item.external.key}`}`),
      ...(item.attention === 'none'
        ? []
        : [
            h.p
              .attr('id', 'backlog-attention')
              .class(styles.note)
              .attr('role', 'status')
              .children(`${item.attention}: ${item.attentionNote ?? ''}`),
          ]),
      h.label
        .class(styles.label)
        .attr('for', 'backlog-status')
        .children(
          'Status',
          SelectField(h, {
            key: 'backlog-status',
            props: {
              id: 'backlog-status',
              label: 'Status',
              value: item.status,
              options: model.columns.map(shown => ({ value: shown.id, label: shown.name })),
              wide: true,
            },
            onEmit: { Changed: ({ value }) => BacklogMessage.Moved({ id: item.id, status: value }) },
          }),
        ),
      h.dl
        .attr('id', 'backlog-properties')
        .class(styles.props)
        .children(
          ...property('Priority', item.priority === 'none' ? 'No priority' : item.priority),
          ...property('Assignee', item.assignee?.id ?? 'Unassigned'),
          ...property('Labels', item.tags.length === 0 ? 'None' : item.tags.join(', ')),
          ...property('Estimate', item.estimate === null ? 'None' : `${item.estimate} pt`),
          ...property('Due', item.dueOn ?? 'None'),
          ...(parent === undefined ? [] : property('Parent', `b:${parent.id} ${parent.title}`)),
          ...(progress.total === 0 ? [] : property('Sub-items', `${progress.done} of ${progress.total} done`)),
        ),
      h.div.class(styles.actions).children(
        ...(startable
          ? [
              Button(h, { props: { type: 'button' }, onPress: BacklogMessage.Started({ id: item.id }) })
                .attr('id', 'backlog-start')
                .class(buttonClasses.primarySm)
                .children('Start agent'),
            ]
          : []),
      ),
      ...(item.body === '' ? [] : [h.p.class(styles.text).children(item.body)]),
      ...(detail.children.length === 0
        ? []
        : [
            h.section.class(styles.sheetSection).children(
              h.h4.class(styles.subhead).children('Sub-items'),
              h.ul.class(styles.plain).children(
                ...detail.children.map(child =>
                  h.li.key(child).children(
                    Button(h, { props: { type: 'button' }, onPress: BacklogMessage.Selected({ id: child }) })
                      .class(buttonClasses.ghostSm)
                      .children(`b:${child} ${model.items.find(each => each.id === child)?.title ?? ''}`),
                  ),
                ),
              ),
            ),
          ]),
      h.section
        .class(styles.sheetSection)
        .children(
          h.h4.class(styles.subhead).children('Links'),
          item.links.length === 0
            ? h.p.class(styles.muted).children('None')
            : h.ul.class(styles.plain).children(...item.links.map(link => h.li.class(truncate).children(`${link.type} ${link.target} (${link.relation})`))),
        ),
      h.section.class(styles.sheetSection).children(
        h.h4.class(styles.subhead).children('Spent'),
        h.p
          .attr('id', 'backlog-spent')
          .class(styles.muted)
          .children(`${detail.spent.calls} calls · ${detail.spent.tokens} tokens · ${cost(detail.spent.costMicros)} · ${detail.receipts.length} attempts`),
      ),
      h.section.class(styles.sheetSection).children(
        h.h4.class(styles.subhead).children('Comments'),
        h.ul
          .class(styles.plain)
          .children(
            ...detail.comments.map(comment =>
              h.li.key(comment.id).children(h.span.class(styles.muted).children(comment.author.id), h.p.class(styles.text).children(comment.body)),
            ),
          ),
        h.form
          .class(styles.create)
          .on('submit', () => BacklogMessage.Commented())
          .children(
            h.input
              .attr('id', 'backlog-comment')
              .class(styles.input)
              .value(model.comment)
              .attr('placeholder', 'Comment')
              .attr('aria-label', 'Comment')
              .on('input', ({ value }) => BacklogMessage.CommentDrafted({ value })),
            Button(h, { props: { type: 'submit' }, onPress: BacklogMessage.Commented() })
              .attr('id', 'backlog-comment-send')
              .class(buttonClasses.secondarySm)
              .children('Send'),
          ),
      ),
      h.section.class(styles.sheetSection).children(
        h.h4.class(styles.subhead).children('Activity'),
        h.ul.class(styles.plain).children(
          ...detail.activity
            .toReversed()
            .slice(0, 30)
            .map(entry => h.li.key(entry.id).class(styles.muted).children(`${entry.kind} · ${entry.actor.id} · ${entry.text}`)),
        ),
      ),
    )
}

const layoutNames = { board: 'Board', list: 'List', feed: 'Feed' } satisfies Readonly<Record<(typeof BoardViews.layouts)[number], string>>

const board = (context: Board) => {
  const model = context.model
  const h = context.h
  const groups = groupsOf(model)
  return h.div
    .attr('id', 'backlog')
    .class(classes(styles.layer, phoneTargets))
    .attr('aria-label', 'Board')
    .on('keydown', keyHandler(model, ''), { preventDefault: true })
    .children(
      h.div.class(styles.frame).children(
        h.header
          .key('head')
          .class(styles.head)
          .children(
            h.div.class(styles.bar).children(
              h.h2.class(styles.title).children('Board'),
              ...(model.available === 'on'
                ? [
                    h.div
                      .class(styles.layouts)
                      .attr('role', 'group')
                      .attr('aria-label', 'Layout')
                      .children(
                        ...BoardViews.layouts.map(layout =>
                          Button(h, { props: { type: 'button' }, onPress: BacklogMessage.Viewed({ view: { ...model.view, layout } }) })
                            .attr('id', `backlog-layout-${layout}`)
                            .class(classes(buttonClasses.ghostSm, styles.layoutButton))
                            .attr('aria-pressed', String(model.view.layout === layout))
                            .children(layoutNames[layout]),
                        ),
                      ),
                    h.div.class(styles.tools).children(
                      h.input
                        .attr('id', 'backlog-search')
                        .attr('type', 'search')
                        .class(styles.search)
                        .value(model.view.search)
                        .attr('placeholder', 'Filter')
                        .attr('aria-label', 'Filter items')
                        .on('input', ({ value }) => BacklogMessage.Viewed({ view: { ...model.view, search: value } })),
                      Button(h, { props: { type: 'button' }, onPress: BacklogMessage.DisplayToggled() })
                        .attr('id', 'backlog-display-toggle')
                        .attr('aria-expanded', String(model.display))
                        .class(buttonClasses.secondarySm)
                        .children('Display'),
                      Button(h, { props: { type: 'button' }, onPress: BacklogMessage.Reconciled() })
                        .attr('id', 'backlog-reconcile')
                        .class(buttonClasses.ghostSm)
                        .children('Reconcile'),
                    ),
                  ]
                : []),
            ),
            ...(model.available === 'on'
              ? [
                  // The capture on its own line under the bar: one field and its Add, the board's primary action.
                  h.form
                    .class(styles.create)
                    .on('submit', () => BacklogMessage.Created())
                    .children(
                      h.input
                        .attr('id', 'backlog-new')
                        .class(styles.input)
                        .value(model.draft)
                        .attr('placeholder', 'New item')
                        .attr('aria-label', 'New item title')
                        .ref(NewItemField)
                        .on('input', ({ value }) => BacklogMessage.Drafted({ value })),
                      Button(h, { props: { type: 'submit' }, onPress: BacklogMessage.Created() })
                        .attr('id', 'backlog-add')
                        .class(buttonClasses.primarySm)
                        .children('Add'),
                    ),
                ]
              : []),
          ),
        // Each strip sits in a slot that is always drawn, so opening one never shifts the board's own elements, and a
        // focused card keeps the focus.
        h.div.key('display-slot').children(...(model.display && model.available === 'on' ? [displayStrip(context)] : [])),
        h.div.key('picks-slot').children(...(model.picked.length > 0 || model.menu !== null ? [pickStrip(context)] : [])),
        model.error === ''
          ? h.p.key('error').attr('id', 'backlog-error').attr('hidden', '')
          : h.p.key('error').attr('id', 'backlog-error').class(inlineError).attr('role', 'alert').children(model.error),
        model.available === 'failed'
          ? h.div
              .key('failed')
              .class(styles.columns)
              .children(
                Button(h, { props: { type: 'button' }, onPress: BacklogMessage.Refresh() })
                  .attr('id', 'backlog-retry')
                  .class(buttonClasses.secondarySm)
                  .children('Retry'),
              )
          : h.div
              .class(styles.body)
              .children(
                model.view.layout === 'feed'
                  ? feed(context)
                  : model.view.layout === 'list'
                    ? h.div.class(styles.list).children(...emptyNote(context), ...groups.map(group => listSection(context, group)))
                    : h.div.class(styles.columns).children(...emptyNote(context), ...groups.map(group => column(context, group))),
                sheet(context),
              ),
      ),
    )
}

/** No item yet: one line and the action that adds the first one. */
const emptyNote = ({ h, model }: Board) =>
  model.items.length > 0
    ? []
    : [
        h.div
          .attr('id', 'backlog-empty')
          .class(styles.emptyBoard)
          .children(
            h.p.class(settingsNote).children('No item yet.'),
            Button(h, { props: { type: 'button' }, onPress: BacklogMessage.AddAsked() })
              .attr('id', 'backlog-add-empty')
              .attr('class', classes(buttonClasses.primarySm, phoneTargets))
              .children('Add an item'),
          ),
      ]

const BacklogDef = Html.component({
  name: 'Backlog',
  model: BacklogModel,
  message: BacklogMessage,
  events: IslandEvents,
})

export const BacklogNoDeps = BacklogDef.make({
  init: $ =>
    $.set({
      available: 'loading',
      columns: [],
      items: [],
      readAt: 0,
      view: urlView(),
      caret: '',
      picked: [],
      selected: '',
      opened: false,
      detail: null,
      dragging: [],
      dragFrom: '',
      draft: '',
      comment: '',
      busy: false,
      error: '',
      confirming: null,
      menu: null,
      menuText: '',
      display: false,
      dump: '',
    }).run(LoadBoard.make()),
  update: {
    Refresh: $ => ($.model.busy ? $ : $.run(LoadBoard.make(), ...($.model.selected === '' ? [] : [LoadItem.make({ id: $.model.selected })]))),
    // A write reloads the board; an open peek follows that reload, so the comment it just sent (or the status a move
    // changed) is drawn without reopening the item. A pick of an item that is gone is dropped.
    Loaded: ($, { columns, items, item, at }) => {
      const asked = $.model.opened || item === undefined || item === '' ? $.model.selected : item
      const ids = new Set(items.map(entry => entry.id))
      const loaded = {
        available: 'on' as const,
        columns,
        items,
        readAt: at ?? $.model.readAt,
        busy: false,
        error: '',
        picked: $.model.picked.filter(id => ids.has(id)),
        selected: asked,
        opened: true,
      }
      return asked === '' ? $.evolve(loaded) : $.evolve(loaded).run(LoadItem.make({ id: asked }))
    },
    Failed: ($, { message }) => $.evolve({ busy: false, error: message, available: $.model.available === 'loading' ? 'failed' : $.model.available }),
    Selected: ($, { id }) => step($, peek({ ...$.model, caret: id }, id)),
    Viewed: ($, { view }) => step($, writeView($.model, view)),
    UrlViewChanged: ($, { view }) => $.evolve({ view }),
    ClosedSheet: $ => $.evolve({ selected: '', detail: null }),
    LoadedDetail: ($, { detail }) => (detail.item.id === $.model.selected ? $.evolve({ detail }) : $),
    Moved: ($, { id, status }) => step($, moveOrConfirm($.model, id, status)),
    // A picked card carries the whole pick (dshfiles); an unpicked one carries itself.
    Dragged: ($, { id, from }) => $.evolve({ dragging: $.model.picked.includes(id) ? $.model.picked : [id], dragFrom: from }),
    Dropped: $ => $.evolve({ dragging: [], dragFrom: '' }),
    DroppedOn: ($, { group, before }) => step($, dropOn($.model, group, before)),
    Drafted: ($, { value }) => $.evolve({ draft: value }),
    Created: $ => {
      const title = $.model.draft.trim()
      return title === '' ? $ : $.evolve({ draft: '', busy: true }).run(CreateItem.make({ title }))
    },
    CommentDrafted: ($, { value }) => $.evolve({ comment: value }),
    Commented: $ => {
      const comment = $.model.comment.trim()
      return comment === '' || $.model.selected === ''
        ? $
        : $.evolve({ comment: '', busy: true }).run(CommentItem.make({ id: $.model.selected, body: comment }))
    },
    Started: ($, { id }) => $.evolve({ busy: true }).run(StartItem.make({ id })),
    Reconciled: $ => $.evolve({ busy: true }).run(ReconcileBoard.make()),
    AcceptConfirmed: $ =>
      $.model.confirming === null
        ? $
        : $.evolve({ busy: true, confirming: null }).run(MoveItem.make({ id: $.model.confirming.id, status: $.model.confirming.status, acceptReview: true })),
    AcceptCancelled: $ => $.evolve({ confirming: null }),
    AddAsked: $ => $.run(HtmlCommand.focus(NewItemField, () => BacklogMessage.AddFocused())),
    AddFocused: $ => $,
    Focused: $ => $,
    Keyed: ($, key) => step($, onKey($.model, key)),
    Clicked: ($, click) => step($, onClick($.model, click)),
    Picked: ($, { id }) => $.evolve({ picked: toggled($.model.picked, id) }),
    ClearedPicks: $ => $.evolve({ picked: [], menu: null, menuText: '' }),
    MenuOpened: ($, { kind }) => step($, openMenu($.model, kind)),
    MenuClosed: $ => $.evolve({ menu: null, menuText: '' }),
    MenuTyped: ($, { value }) => $.evolve({ menuText: value }),
    MenuChose: ($, { value }) => step($, chooseFromMenu($.model, value)),
    DisplayToggled: $ => $.evolve({ display: !$.model.display }),
    DumpDrafted: ($, { value }) => $.evolve({ dump: value }),
    Dumped: $ => ($.model.dump.trim() === '' ? $ : $.evolve({ dump: '', busy: true }).run(CaptureItems.make({ text: $.model.dump }))),
  },
  subscriptions: () => [
    Subscription.make('boardUrl', PluginUrlState.changes.pipe(Stream.map(() => BacklogMessage.UrlViewChanged({ view: urlView() })))),
    // Runs, reviews and syncs move items on the server: the watch is the signal to read the board again.
    Subscription.make(
      'boardChanges',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(backlogWatch, {})))).pipe(
        Stream.filter(change => change._tag === 'Changed'),
        Stream.map(() => BacklogMessage.Refresh()),
        Stream.catch(() => Stream.empty),
      ),
    ),
  ],
  // Nothing until the first read answers, so the panel never flashes an empty board before the columns arrive.
  view: (h, model) => (model.available === 'loading' ? h.div.attr('id', 'backlog-island-empty').attr('hidden', '').children() : board({ h, model })),
})

/** The board on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const Backlog = BacklogNoDeps.pipe(
  Component.provide([
    LoadBoard.layer,
    LoadItem.layer,
    MoveItem.layer,
    CreateItem.layer,
    CommentItem.layer,
    StartItem.layer,
    ReconcileBoard.layer,
    WriteItems.layer,
    CaptureItems.layer,
    AskAccept.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export default { component: Backlog, events: IslandEvents, urlParams } satisfies IslandModule
