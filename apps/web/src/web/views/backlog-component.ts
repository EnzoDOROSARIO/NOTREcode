import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  backlogComment,
  backlogCreate,
  backlogGet,
  backlogList,
  backlogMove,
  backlogReconcile,
  backlogStart,
  backlogWatch,
  Column,
  Item,
  ItemDetail,
} from '@maocode/backlog/contracts'
import { configSet } from '@maocode/config/contracts'
import { Context, Effect, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError, explainError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { BoardFilter, PageUrl } from '../url-state.ts'

/**
 * The kanban board as an Effect UI island (`effect-ui/island.ts`): columns from `backlog.list`, drag or ←/→ to move, an
 * item sheet with links, spend, comments and activity, and the `backlog.watch` change that reads the board again. It
 * reads and writes through the page's connection, so the shell hands it nothing; its one event says the person closed
 * the board (`plans/30-effect-ui.md`, phase 1).
 */
export const BacklogMessage = UiSchema.TaggedEnum({
  Loaded: { columns: Schema.Array(Column), items: Schema.Array(Item) },
  Off: {},
  Failed: { message: Schema.String },
  Selected: { id: Schema.String },
  ClosedSheet: {},
  LoadedDetail: { detail: ItemDetail },
  Moved: { id: Schema.String, status: Schema.String },
  Dragged: { id: Schema.String },
  /** The drag ended: `completed` is false when the browser cancelled it, so the card is no longer carried. */
  Dropped: { completed: Schema.Boolean },
  Drafted: { value: Schema.String },
  Created: {},
  CommentDrafted: { value: Schema.String },
  Commented: {},
  Started: { id: Schema.String },
  Reconciled: {},
  /** The board's filter, from its select: every card, or the ones a person has to answer. */
  Filtered: { filter: BoardFilter },
  UrlFilterChanged: { filter: BoardFilter },
  Enabled: {},
  AcceptConfirmed: {},
  AcceptCancelled: {},
  Close: {},
  Refresh: {},
  /** The empty board's "Add an item": the caret goes to the new-item field in the header. */
  AddAsked: {},
  AddFocused: {},
  /**
   * ↑ or ↓ on a card: the caret moves to the neighbouring visible card of the same column. `id` is the card the person
   * was on, and the update names the neighbour from the board it holds, so a hidden card is never a stop.
   */
  FocusAsked: { id: Schema.String, direction: Schema.Literals(['up', 'down']) },
})
export type BacklogMessage = typeof BacklogMessage.Type

/** What the island tells the page: the person closed the board. */
export const BacklogEvents = UiSchema.TaggedEnum({ Closed: {} })
export type BacklogEvents = typeof BacklogEvents.Type

/** The type a dragged card carries, so a column accepts the board's own drags only. */
const dragType = 'application/x-maocode-backlog'

type BacklogReply = typeof BacklogMessage.Type

/** A missing `backlog.list` means the plugin is off, the state the board draws with its switch. */
const isOff = (error: unknown) => {
  const explained = explainError(error)
  return explained.tag === 'ResolutionError' || (explained.tag === 'OperationDenied' && explained.text.includes('backlog.list'))
}

export const boardFailure = (error: unknown): BacklogReply => (isOff(error) ? BacklogMessage.Off() : BacklogMessage.Failed({ message: describeError(error) }))

/** The board read, as one Message: the columns and items, the plugin's off state, or why the read failed. */
const readBoard = (client: Context.Service.Shape<typeof KernelClient>) =>
  client.invoke(backlogList, {}).pipe(
    Effect.map(board => BacklogMessage.Loaded({ columns: board.columns, items: board.items })),
    Effect.catch(error => Effect.succeed(boardFailure(error))),
  )

/** One write, then the board again (the sheet reloads from the watch); a write failure names its reason. */
const writeThenLoad =
  (client: Context.Service.Shape<typeof KernelClient>) =>
  <A, E>(write: Effect.Effect<A, E>): Effect.Effect<BacklogReply> =>
    write.pipe(
      Effect.andThen(readBoard(client)),
      Effect.catch(error => Effect.succeed<BacklogReply>(BacklogMessage.Failed({ message: describeError(error) }))),
    )

export class LoadBoard extends Command.Service<LoadBoard>()('backlog-island/LoadBoard', {
  args: {},
  success: BacklogMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (): Effect.Effect<BacklogReply> => readBoard(client)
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

/** Turning the plugin on is a config write the running runtime applies at once (a new generation). */
export class EnableBacklog extends Command.Service<EnableBacklog>()('backlog-island/EnableBacklog', {
  args: {},
  success: BacklogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () => writeThenLoad(client)(client.invoke(configSet, { key: 'backlog.enabled', value: true }))
    }),
  )
}

type BacklogService = LoadBoard | LoadItem | MoveItem | CreateItem | CommentItem | StartItem | ReconcileBoard | EnableBacklog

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
  layer: css.class({ position: 'fixed', inset: 0, zIndex: 40, display: 'flex', flexDirection: 'column', backgroundColor: 'bg' }),
  /** The board's page: one quiet lane, centred, so the columns read as a list and not as an edge-to-edge wall. */
  frame: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    width: '100%',
    maxWidth: '880px',
    marginInline: 'auto',
    minHeight: 0,
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    phone: { paddingInline: 1, flexWrap: 'wrap', rowGap: 1 },
  }),
  title: css.class({ margin: 0, marginRight: 'auto', fontSize: 'lg', fontWeight: 'semibold', phone: { flex: '1 1 auto', minWidth: 0 } }),
  /** Reconcile and the filter: the board's own tools, stacked under the heading on a phone and after the capture. */
  tools: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, phone: { order: 2, flex: '1 1 auto', flexWrap: 'wrap' } }),
  create: css.class({ display: 'flex', gap: 1, minWidth: 0, phone: { order: 3, flexBasis: '100%' } }),
  close: css.class({ phone: { order: 1 } }),
  input: css.class(field, { minWidth: 0, flex: '1 1 auto' }),
  body: css.class({ position: 'relative', display: 'flex', flex: '1 1 auto', minHeight: 0 }),
  columns: css.class({
    display: 'flex',
    gap: 1.5,
    flex: '1 1 auto',
    padding: 2,
    overflowX: 'auto',
    scrollSnapType: 'x mandatory',
    phone: { padding: 1, gap: 1 },
  }),
  column: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    flex: '0 0 260px',
    minHeight: 0,
    padding: 1,
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    scrollSnapAlign: 'start',
    phone: { flexBasis: '85%' },
    '&[data-drop="true"]': { outlineWidth: '2px', outlineStyle: 'dashed', outlineColor: 'border-strong' },
  }),
  columnHead: css.class({ display: 'flex', justifyContent: 'space-between', margin: 0, fontSize: 'sm', fontWeight: 'normal', color: 'fg-muted' }),
  /** A count of cards a person can count: drawn only when there is one, so no column wears a zero badge. */
  columnCount: css.class({ color: 'fg-subtle', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums' }),
  cards: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto' }),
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
    _focus: { borderColor: 'border-strong' },
    '&[data-selected="true"]': { borderColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  /** The title row: a neutral mark says the card waits on a person, with the word beside it. */
  cardTitle: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }),
  cardMark: css.class({ flex: '0 0 auto', width: '6px', height: '6px', borderRadius: 'px', backgroundColor: 'fg-muted', transform: 'rotate(45deg)' }),
  cardMeta: css.class({ display: 'flex', gap: 1, color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono' }),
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
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, fontSize: 'sm' }),
  subhead: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  note: css.class({ margin: 0, padding: 1, borderRadius: 'md', backgroundColor: 'bg-muted', fontSize: 'sm' }),
  text: css.class({ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 'sm' }),
  muted: css.class({ color: 'fg-muted', overflowWrap: 'anywhere', fontSize: 'xs' }),
  actions: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap' }),
  confirm: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    flexWrap: 'wrap',
    paddingBlock: 1,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-muted',
    fontSize: 'sm',
    phone: { paddingInline: 1 },
  }),
}

const BacklogModel = Schema.Struct({
  /** `off`: the backlog plugin is not loaded; the board offers to turn it on. */
  available: Schema.Literals(['loading', 'off', 'on', 'failed']),
  columns: Schema.Array(Column),
  items: Schema.Array(Item),
  /** Which cards are drawn: every one, or only the ones a person has to answer. The URL is its home (`boardFilter`). */
  filter: BoardFilter,
  /** The item the sheet shows; '' when closed. */
  selected: Schema.String,
  detail: Schema.NullOr(ItemDetail),
  /** The card a drag carries: the columns outline while it is set. */
  dragging: Schema.String,
  draft: Schema.String,
  comment: Schema.String,
  /** A write the board waits for: the controls that would send another stay disabled. */
  busy: Schema.Boolean,
  error: Schema.String,
  /** A move to done of an item whose review is pending, waiting for the person to accept that review. */
  confirming: Schema.NullOr(Schema.Struct({ id: Schema.String, status: Schema.String })),
})

type BacklogModel = typeof BacklogModel.Type

/** A step the board takes: the Model it holds, and the Commands it runs. */
interface BoardStep {
  readonly model: BacklogModel
  readonly commands: ReadonlyArray<Command.Command<BacklogMessage, BacklogService>>
}

interface BoardSetter {
  set(model: BacklogModel): Component.Step<BacklogModel, BacklogMessage, BacklogEvents, any, any>
}

const step = (apply: BoardSetter, next: BoardStep): Component.Step<BacklogModel, BacklogMessage, BacklogEvents, any, any> =>
  apply.set(next.model).run(...next.commands)

/** Done while the item's review waits for a decision asks first: the move accepts that review (`acceptReview`). */
const moveOrConfirm = (board: BacklogModel, id: string, status: string): BoardStep => {
  const toDone = board.columns.find(column => column.id === status)?.category === 'done'
  const pending = toDone && board.items.find(each => each.id === id)?.attention === 'review'
  return pending
    ? { model: { ...board, dragging: '', confirming: { id, status } }, commands: [] }
    : { model: { ...board, busy: true, dragging: '', confirming: null }, commands: [MoveItem.make({ id, status, acceptReview: false })] }
}

/** What the board's view helpers draw with: the panel's element vocabulary, and the Model they read. */
interface Board {
  readonly h: Html.H<BacklogMessage>
  readonly model: BacklogModel
}

const cost = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`

/** ← / → move the focused card one column; the board and the sheet's status select do the same. */
const neighbour = (board: BacklogModel, status: string, step: number) => {
  const index = board.columns.findIndex(column => column.id === status)
  return index === -1 ? undefined : board.columns[index + step]?.id
}

/** The cards one column draws: the board's filter decides, so a card it hides is not a stop for ↑ / ↓. */
const visibleCards = (board: BacklogModel, status: string) =>
  board.items.filter(item => item.status === status && (board.filter === 'all' || item.attention !== 'none'))

/** ↑ / ↓ move the caret to the neighbouring visible card of the same column; the ends of a column are boundaries. */
const neighbourCard = (board: BacklogModel, id: string, step: number) => {
  const item = board.items.find(each => each.id === id)
  if (item === undefined) return undefined
  const row = visibleCards(board, item.status)
  const index = row.findIndex(each => each.id === id)
  return index === -1 ? undefined : row[index + step]?.id
}

/**
 * The button that carries one card, named after its item: the view puts it on the row it draws and the update focuses
 * the neighbour's, so the caret moves through the refs of this board instance and never a document selector.
 */
const cardRef = (id: string) => Html.ref(`BacklogCard-${id}`, 'button')

/** The empty board's one action: the caret goes to the new-item field, so typing adds the first item. */
const NewItemField = Html.ref('NewItemField', 'input')

const confirmBar = ({ h, model }: Board) => {
  const pending = model.confirming
  if (pending === null) return h.div.attr('id', 'backlog-confirm').attr('hidden', '')
  const item = model.items.find(each => each.id === pending.id)
  return h.div
    .attr('id', 'backlog-confirm')
    .class(classes(styles.confirm, phoneTargets))
    .attr('role', 'alertdialog')
    .attr('aria-label', 'Accept the review')
    .children(
      h.span.class(styles.text).children(`b:${pending.id}${item === undefined ? '' : ` ${item.title}`}: accept the review and move to done?`),
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BacklogMessage.AcceptConfirmed() })
        .attr('id', 'backlog-accept-confirm')
        .class(buttonClasses.primarySm)
        .children('Accept and move'),
      Button(h, { props: { type: 'button' }, onPress: BacklogMessage.AcceptCancelled() })
        .attr('id', 'backlog-accept-cancel')
        .class(buttonClasses.secondarySm)
        .children('Cancel'),
    )
}

const card = ({ h, model }: Board, item: Item) =>
  h.li.key(item.id).children(
    h.button
      .attr('id', `backlog-card-${item.id}`)
      .class(styles.card)
      .ref(cardRef(item.id))
      .draggable({ [dragType]: item.id }, { effectAllowed: 'move' })
      .on('dragstart', () => BacklogMessage.Dragged({ id: item.id }))
      .on('dragend', ({ dropped }) => BacklogMessage.Dropped({ completed: dropped }))
      .on('click', () => BacklogMessage.Selected({ id: item.id }))
      .on(
        'keydown',
        ({ key }) => {
          if (key === 'ArrowUp' || key === 'ArrowDown') return BacklogMessage.FocusAsked({ id: item.id, direction: key === 'ArrowUp' ? 'up' : 'down' })
          const status = key === 'ArrowRight' ? neighbour(model, item.status, 1) : key === 'ArrowLeft' ? neighbour(model, item.status, -1) : undefined
          return status === undefined ? undefined : BacklogMessage.Moved({ id: item.id, status })
        },
        // Only the arrows the handler answers are cancelled: Enter and Space keep activating the card.
        { preventDefault: true },
      )
      .attr('data-selected', String(item.id === model.selected))
      .attr(
        'aria-label',
        `b:${item.id} ${item.title}, ${item.status}${item.attention === 'none' ? '' : `, needs ${item.attention}`}. Up and down move between cards; left and right move this one to another column.`,
      )
      .children(
        h.span
          .class(styles.cardTitle)
          .children(
            ...(item.attention === 'none' ? [] : [h.span.class(styles.cardMark).attr('data-mark', 'attention').attr('aria-hidden', 'true').children()]),
            h.span.class(truncate).children(item.title),
          ),
        h.span.class(styles.cardMeta).children(
          `b:${item.id}`,
          // The mark is a shape; the word says what it means, so the state is never carried by color alone.
          ...(item.attention === 'none' ? [] : [`needs ${item.attention}`]),
          ...(item.priority === 'none' ? [] : [item.priority]),
          ...(item.claim === null ? [] : [`@${item.claim.holder.id}`]),
          ...(item.external === null ? [] : [item.external.key]),
        ),
      ),
  )

const column = (board: Board, shown: Column) => {
  const items = visibleCards(board.model, shown.id)
  return board.h.section
    .key(shown.id)
    .attr('id', `backlog-column-${shown.id}`)
    .class(styles.column)
    .dropTarget({ accepts: [dragType], dropEffect: 'move' })
    .on('drop', () => BacklogMessage.Moved({ id: board.model.dragging, status: shown.id }))
    .attr('data-drop', String(board.model.dragging !== ''))
    .attr('aria-label', `${shown.name}, ${items.length} items`)
    .children(
      // An empty column draws its name alone: a zero badge is a count of nothing, and the column still takes a drop.
      board.h.h3
        .class(styles.columnHead)
        .children(shown.name, ...(items.length === 0 ? [] : [board.h.span.class(styles.columnCount).children(String(items.length))])),
      board.h.ul.class(styles.cards).children(...items.map(item => card(board, item))),
    )
}

const sheet = ({ h, model }: Board) => {
  const detail = model.detail
  if (model.selected === '' || detail === null) return h.div.attr('hidden', '')
  const item = detail.item
  const closed = model.columns.find(column => column.id === item.status)?.category
  const startable = closed !== 'done' && closed !== 'dropped' && closed !== 'review' && item.claim === null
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
      h.span.class(styles.muted).children(`b:${item.id} · ${item.priority} · ${item.createdBy.id}${item.external === null ? '' : ` · ${item.external.key}`}`),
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
          h.select
            .attr('id', 'backlog-status')
            .class(styles.input)
            .value(item.status)
            .on('change', ({ value }) => BacklogMessage.Moved({ id: item.id, status: value }))
            .children(
              ...model.columns.map(shown =>
                h.option
                  .attr('value', shown.id)
                  .selected(shown.id === item.status)
                  .children(shown.name),
              ),
            ),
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
      h.section
        .class(styles.section)
        .children(
          h.h4.class(styles.subhead).children('Links'),
          item.links.length === 0
            ? h.p.class(styles.muted).children('None')
            : h.ul.class(styles.list).children(...item.links.map(link => h.li.class(truncate).children(`${link.type} ${link.target} (${link.relation})`))),
        ),
      h.section.class(styles.section).children(
        h.h4.class(styles.subhead).children('Spent'),
        h.p
          .attr('id', 'backlog-spent')
          .class(styles.muted)
          .children(`${detail.spent.calls} calls · ${detail.spent.tokens} tokens · ${cost(detail.spent.costMicros)} · ${detail.receipts.length} attempts`),
      ),
      h.section.class(styles.section).children(
        h.h4.class(styles.subhead).children('Comments'),
        h.ul
          .class(styles.list)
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
      h.section.class(styles.section).children(
        h.h4.class(styles.subhead).children('Activity'),
        h.ul.class(styles.list).children(
          ...detail.activity
            .toReversed()
            .slice(0, 30)
            .map(entry => h.li.key(entry.id).class(styles.muted).children(`${entry.kind} · ${entry.actor.id} · ${entry.text}`)),
        ),
      ),
    )
}

const board = (context: Board) =>
  context.h.div
    .attr('id', 'backlog')
    .class(classes(styles.layer, phoneTargets))
    .attr('role', 'dialog')
    .attr('aria-modal', 'true')
    .attr('aria-label', 'Board')
    .on(
      'keydown',
      ({ key }) => {
        if (key !== 'Escape') return undefined
        if (context.model.confirming !== null) return BacklogMessage.AcceptCancelled()
        return context.model.selected === '' ? BacklogMessage.Close() : BacklogMessage.ClosedSheet()
      },
      { preventDefault: true },
    )
    .children(
      context.h.div.class(styles.frame).children(
        context.h.header.class(styles.head).children(
          context.h.h2.class(styles.title).children('Board'),
          ...(context.model.available === 'on'
            ? [
                // The capture leads: one field and its Add, the board's primary action.
                context.h.form
                  .class(styles.create)
                  .on('submit', () => BacklogMessage.Created())
                  .children(
                    context.h.input
                      .attr('id', 'backlog-new')
                      .class(styles.input)
                      .value(context.model.draft)
                      .attr('placeholder', 'New item')
                      .attr('aria-label', 'New item title')
                      .ref(NewItemField)
                      .on('input', ({ value }) => BacklogMessage.Drafted({ value })),
                    Button(context.h, { props: { type: 'submit' }, onPress: BacklogMessage.Created() })
                      .attr('id', 'backlog-add')
                      .class(buttonClasses.primarySm)
                      .children('Add'),
                  ),
                // The board's own tools: quiet, and stacked under the heading when the pane is narrow.
                context.h.div.class(styles.tools).children(
                  Button(context.h, { props: { type: 'button' }, onPress: BacklogMessage.Reconciled() })
                    .attr('id', 'backlog-reconcile')
                    .class(buttonClasses.secondarySm)
                    .children('Reconcile'),
                  // What the board draws: every card, or the ones a person has to answer. Its value is the URL's
                  // `boardFilter`, so a shared link opens the same view of the board.
                  context.h.select
                    .attr('id', 'backlog-filter')
                    .class(styles.input)
                    .attr('aria-label', 'Show cards')
                    .value(context.model.filter)
                    .on('change', ({ value }) => BacklogMessage.Filtered({ filter: value === 'attention' ? 'attention' : 'all' }))
                    .children(
                      context.h.option
                        .attr('value', 'all')
                        .selected(context.model.filter === 'all')
                        .children('All cards'),
                      context.h.option
                        .attr('value', 'attention')
                        .selected(context.model.filter === 'attention')
                        .children('Needs attention'),
                    ),
                ),
              ]
            : []),
          Button(context.h, { props: { type: 'button' }, onPress: BacklogMessage.Close() })
            .attr('id', 'backlog-close')
            .class(classes(buttonClasses.icon, styles.close))
            .attr('aria-label', 'Close board')
            .children('×'),
        ),
        confirmBar(context),
        context.model.error === ''
          ? context.h.p.attr('id', 'backlog-error').attr('hidden', '')
          : context.h.p.attr('id', 'backlog-error').class(inlineError).attr('role', 'alert').children(context.model.error),
        context.model.available === 'failed'
          ? context.h.div.class(styles.columns).children(
              Button(context.h, { props: { type: 'button' }, onPress: BacklogMessage.Refresh() })
                .attr('id', 'backlog-retry')
                .class(buttonClasses.secondarySm)
                .children('Retry'),
            )
          : context.model.available === 'off'
            ? context.h.div.class(styles.columns).children(
                context.h.p.class(settingsNote).children('The backlog plugin is off.'),
                Button(context.h, { props: { type: 'button' }, onPress: BacklogMessage.Enabled() })
                  .attr('id', 'backlog-enable')
                  .class(buttonClasses.primarySm)
                  .children('Turn on'),
              )
            : context.h.div.class(styles.body).children(
                context.h.div.class(styles.columns).children(
                  // No item yet: one line and the action that adds the first one.
                  ...(context.model.items.length === 0
                    ? [
                        context.h.div
                          .attr('id', 'backlog-empty')
                          .class(styles.emptyBoard)
                          .children(
                            context.h.p.class(settingsNote).children('No item yet.'),
                            Button(context.h, { props: { type: 'button' }, onPress: BacklogMessage.AddAsked() })
                              .attr('id', 'backlog-add-empty')
                              .attr('class', classes(buttonClasses.primarySm, phoneTargets))
                              .children('Add an item'),
                          ),
                      ]
                    : []),
                  ...context.model.columns.map(shown => column(context, shown)),
                ),
                sheet(context),
              ),
      ),
    )

const BacklogDef = Html.component({
  name: 'Backlog',
  model: BacklogModel,
  message: BacklogMessage,
  events: BacklogEvents,
})

export const BacklogNoDeps = BacklogDef.make({
  init: $ =>
    $.set({
      available: 'loading',
      columns: [],
      items: [],
      filter: PageUrl.read().boardFilter,
      selected: '',
      detail: null,
      dragging: '',
      draft: '',
      comment: '',
      busy: false,
      error: '',
      confirming: null,
    }).run(LoadBoard.make()),
  update: {
    Refresh: $ => ($.model.busy ? $ : $.run(LoadBoard.make(), ...($.model.selected === '' ? [] : [LoadItem.make({ id: $.model.selected })]))),
    // A write reloads the board; an open sheet follows that reload, so the comment it just sent (or the status a move
    // changed) is drawn without reopening the item.
    Loaded: ($, { columns, items }) => {
      const loaded = { available: 'on' as const, columns, items, busy: false, error: '' }
      return $.model.selected === '' ? $.evolve(loaded) : $.evolve(loaded).run(LoadItem.make({ id: $.model.selected }))
    },
    Off: $ => $.evolve({ available: 'off', busy: false }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message, available: $.model.available === 'loading' ? 'failed' : $.model.available }),
    Enabled: $ => ($.model.busy ? $ : $.evolve({ busy: true }).run(EnableBacklog.make())),
    Selected: ($, { id }) => $.evolve({ selected: id, detail: null, comment: '' }).run(LoadItem.make({ id })),
    Filtered: ($, { filter }) => {
      PageUrl.write({ boardFilter: filter === 'all' ? null : filter })
      return $.evolve({ filter })
    },
    UrlFilterChanged: ($, { filter }) => $.evolve({ filter }),
    ClosedSheet: $ => $.evolve({ selected: '', detail: null }),
    LoadedDetail: ($, { detail }) => (detail.item.id === $.model.selected ? $.evolve({ detail }) : $),
    Moved: ($, { id, status }) => step($, moveOrConfirm($.model, id, status)),
    Dragged: ($, { id }) => $.evolve({ dragging: id }),
    Dropped: $ => $.evolve({ dragging: '' }),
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
    Close: $ => $.emit(BacklogEvents.Closed()),
    AddAsked: $ => $.run(HtmlCommand.focus(NewItemField, () => BacklogMessage.AddFocused())),
    AddFocused: $ => $,
    // The caret moves and nothing else does: a boundary sends no focus, so ↑ / ↓ never wraps or changes the filter.
    FocusAsked: ($, { id, direction }) => {
      const next = neighbourCard($.model, id, direction === 'up' ? -1 : 1)
      return next === undefined ? $ : $.run(HtmlCommand.Focus.make({ ref: cardRef(next) }).pipe(Command.asNoop))
    },
  },
  subscriptions: () => [
    Subscription.make('boardUrl', PageUrl.changes.pipe(Stream.map(() => BacklogMessage.UrlFilterChanged({ filter: PageUrl.read().boardFilter })))),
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
  // Nothing until the first read answers: the board covers the page, so an empty one before the plugin answered would
  // hide the page it opened over (and its modal would eat the clicks).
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
    EnableBacklog.layer,
  ]),
)
