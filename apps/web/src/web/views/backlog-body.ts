import {
  backlogComment,
  backlogCreate,
  backlogGet,
  backlogList,
  backlogMove,
  backlogReconcile,
  backlogStart,
  type Column,
  type Item,
} from '@maocode/backlog/contracts'
import { configSet } from '@maocode/config/contracts'
import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets, settingsNote, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './backlog.ts'
import { ButtonStyles, pressable } from '../ui/button.ts'

const load = KernelClient.use(client =>
  Effect.map(client.invoke(backlogList, {}), board => Message.Loaded({ columns: board.columns, items: board.items })),
).pipe(Effect.catch(error => Effect.succeed(describeError(error).includes('backlog.list') ? Message.Off() : Message.Failed({ message: describeError(error) }))))

const LoadBoard = Command.define('LoadBoard', { messages: [Message.Loaded, Message.Off, Message.Failed], execute: load })

const LoadDetail = Command.define('LoadItem', {
  args: { id: Schema.String },
  messages: [Message.LoadedDetail, Message.Failed],
  execute: ({ id }: { readonly id: string }) =>
    KernelClient.use(client => Effect.map(client.invoke(backlogGet, { id }), detail => Message.LoadedDetail({ detail }))).pipe(
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** A write, then the board again; the sheet reloads from the watch. */
const write = <A, E>(name: string, effect: Effect.Effect<A, E, KernelClient>) =>
  Command.define(name, {
    messages: [Message.Loaded, Message.Off, Message.Failed],
    execute: effect.pipe(
      Effect.andThen(load),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
  })

const Move = (id: string, status: string, acceptReview = false) =>
  write(
    'MoveItem',
    KernelClient.use(client => client.invoke(backlogMove, acceptReview ? { id, status, acceptReview } : { id, status })),
  )()
const Create = (title: string) =>
  write(
    'CreateItem',
    KernelClient.use(client => client.invoke(backlogCreate, { title, status: 'todo' })),
  )()
const AddComment = (id: string, body: string) =>
  write(
    'CommentItem',
    KernelClient.use(client => client.invoke(backlogComment, { id, body })),
  )()
const Start = (id: string) =>
  write(
    'StartItem',
    KernelClient.use(client => client.invoke(backlogStart, { id })),
  )()
const Reconcile = write(
  'ReconcileBoard',
  KernelClient.use(client => client.invoke(backlogReconcile, {})),
)
// Turning the plugin on is a config write the running runtime applies at once (a new generation).
const Enable = write(
  'EnableBacklog',
  KernelClient.use(client => client.invoke(configSet, { key: 'backlog.enabled', value: true })),
)

const closedModel = (model: Model): Model => ({ ...model, open: false, selected: '', detail: null, dragging: '', confirming: null })

/** The empty board's one action: the caret goes to the new-item field, so typing adds the first item. */
const FocusNewItem = Command.define('FocusNewItem', {
  messages: [Message.AddFocused],
  execute: Dom.focus('#backlog-new').pipe(
    Effect.as(Message.AddFocused()),
    Effect.catchTag('ElementNotFound', () => Effect.succeed(Message.AddFocused())),
  ),
})

/** Done while the item's review waits for a decision asks first: the move accepts that review (`acceptReview`). */
const moveOrConfirm = (model: Model, id: string, status: string): Update.Return<Model, Message, KernelClient> => {
  const item = model.items.find(each => each.id === id)
  const toDone = model.columns.find(column => column.id === status)?.category === 'done'
  if (toDone && item?.attention === 'review') return { model: { ...model, dragging: '', confirming: { id, status } } }
  return { model: { ...model, busy: true, dragging: '', confirming: null }, commands: [Move(id, status)] }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Opened: () => ({ model: { ...model, open: true }, commands: [LoadBoard()] }),
    Closed: () => ({ model: closedModel(model) }),
    Refresh: () => ({
      model,
      commands: model.open ? [LoadBoard(), ...(model.selected === '' ? [] : [LoadDetail({ id: model.selected })])] : [],
    }),
    Loaded: ({ columns, items }) => ({ model: { ...model, available: 'on', columns, items, busy: false, error: '' } }),
    Off: () => ({ model: { ...model, available: 'off', busy: false } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
    Enabled: () => (model.busy ? { model } : { model: { ...model, busy: true }, commands: [Enable()] }),
    Selected: ({ id }) => ({ model: { ...model, selected: id, detail: null, comment: '' }, commands: [LoadDetail({ id })] }),
    ClosedSheet: () => ({ model: { ...model, selected: '', detail: null } }),
    LoadedDetail: ({ detail }) => (detail.item.id === model.selected ? { model: { ...model, detail } } : { model }),
    Moved: ({ id, status }) => moveOrConfirm(model, id, status),
    DragStarted: ({ id }) => ({ model: { ...model, dragging: id } }),
    Dropped: ({ status }) => (model.dragging === '' ? { model } : moveOrConfirm(model, model.dragging, status)),
    Drafted: ({ value }) => ({ model: { ...model, draft: value } }),
    Created: () => (model.draft.trim() === '' ? { model } : { model: { ...model, draft: '', busy: true }, commands: [Create(model.draft.trim())] }),
    CommentDrafted: ({ value }) => ({ model: { ...model, comment: value } }),
    Commented: () =>
      model.comment.trim() === '' || model.selected === ''
        ? { model }
        : { model: { ...model, comment: '', busy: true }, commands: [AddComment(model.selected, model.comment.trim()), LoadDetail({ id: model.selected })] },
    Started: ({ id }) => ({ model: { ...model, busy: true }, commands: [Start(id)] }),
    Reconciled: () => ({ model: { ...model, busy: true }, commands: [Reconcile()] }),
    AcceptConfirmed: () =>
      model.confirming === null
        ? { model }
        : { model: { ...model, busy: true, confirming: null }, commands: [Move(model.confirming.id, model.confirming.status, true)] },
    AcceptCancelled: () => ({ model: { ...model, confirming: null } }),
    AddAsked: () => ({ model, commands: [FocusNewItem()] }),
    AddFocused: () => ({ model }),
  })

const ActionStyle = ButtonStyles.secondarySm
const PrimaryStyle = ButtonStyles.primarySm
const IconStyle = ButtonStyles.icon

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
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    phone: { paddingInline: 1, flexWrap: 'wrap' },
  }),
  title: css.class({ margin: 0, marginRight: 'auto', fontSize: 'lg', fontWeight: 'semibold' }),
  create: css.class({ display: 'flex', gap: 1, phone: { order: 3, width: '100%' } }),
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
  columnHead: css.class({ display: 'flex', justifyContent: 'space-between', margin: 0, fontSize: 'sm', fontWeight: 'semibold', color: 'fg-muted' }),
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
    '&[data-attention="true"]': { borderLeftWidth: '3px', borderLeftColor: 'warning' },
    phone: { minHeight: '44px' },
  }),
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
  sheetHead: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1 }),
  sheetTitle: css.class({ margin: 0, marginRight: 'auto', fontSize: 'lg', fontWeight: 'semibold' }),
  label: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, fontSize: 'xs', color: 'fg-muted' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, fontSize: 'sm' }),
  subhead: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  note: css.class({ margin: 0, padding: 1, borderRadius: 'md', backgroundColor: 'bg-muted', fontSize: 'sm' }),
  text: css.class({ margin: 0, whiteSpace: 'pre-wrap', fontSize: 'sm' }),
  muted: css.class({ color: 'fg-muted', fontSize: 'xs' }),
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

const confirmBar = (model: Model, h: HtmlBuilder<Message>): Html => {
  const pending = model.confirming
  if (pending === null) return h.div([h.Id('backlog-confirm'), h.Hidden(true)], [])
  const item = model.items.find(each => each.id === pending.id)
  return h.div(
    [h.Id('backlog-confirm'), h.Class(classes(styles.confirm, phoneTargets)), h.Role('alertdialog'), h.AriaLabel('Accept the review')],
    [
      h.span([h.Class(styles.text)], [`b:${pending.id}${item === undefined ? '' : ` ${item.title}`}: accept the review and move to done?`]),
      Button.view(
        {
          label: 'Accept and move',
          style: PrimaryStyle,
          disabled: model.busy,
          onClick: Message.AcceptConfirmed(),
          attributes: { button: [h.Id('backlog-accept-confirm')] },
        },
        h,
      ),
      Button.view({ label: 'Cancel', style: ActionStyle, onClick: Message.AcceptCancelled(), attributes: { button: [h.Id('backlog-accept-cancel')] } }, h),
    ],
  )
}

const cost = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`

/** ← / → move the focused card one column; the board and the sheet's status select do the same. */
const neighbour = (columns: ReadonlyArray<Column>, status: string, step: number) => {
  const index = columns.findIndex(column => column.id === status)
  return columns[index + step]?.id
}

const card = (model: Model, item: Item, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    item.id,
    [],
    [
      h.button(
        [
          h.Id(`backlog-card-${item.id}`),
          h.Class(styles.card),
          h.Draggable(true),
          h.OnDragStart(Message.DragStarted({ id: item.id })),
          h.OnClick(Message.Selected({ id: item.id })),
          h.OnKeyDownPreventDefault(key => {
            const status =
              key === 'ArrowRight' ? neighbour(model.columns, item.status, 1) : key === 'ArrowLeft' ? neighbour(model.columns, item.status, -1) : undefined
            return status === undefined ? Option.none() : Option.some(Message.Moved({ id: item.id, status }))
          }),
          h.DataAttribute('selected', item.id === model.selected ? 'true' : 'false'),
          h.DataAttribute('attention', item.attention === 'none' ? 'false' : 'true'),
          h.AriaLabel(`b:${item.id} ${item.title}, ${item.status}${item.attention === 'none' ? '' : `, needs ${item.attention}`}. Arrow keys move it.`),
        ],
        [
          h.span([h.Class(truncate)], [item.title]),
          h.span(
            [h.Class(styles.cardMeta)],
            [
              `b:${item.id}`,
              ...(item.priority === 'none' ? [] : [item.priority]),
              ...(item.claim === null ? [] : [`@${item.claim.holder.id}`]),
              ...(item.external === null ? [] : [item.external.key]),
            ],
          ),
        ],
      ),
    ],
  )

const columnView = (model: Model, column: Column, h: HtmlBuilder<Message>) => {
  const items = model.items.filter(item => item.status === column.id)
  return h.keyed('section')(
    column.id,
    [
      h.Id(`backlog-column-${column.id}`),
      h.Class(styles.column),
      h.AllowDrop(),
      h.OnDrop(Message.Dropped({ status: column.id })),
      h.DataAttribute('drop', model.dragging !== '' ? 'true' : 'false'),
      h.AriaLabel(`${column.name}, ${items.length} items`),
    ],
    [
      h.h3([h.Class(styles.columnHead)], [column.name, h.span([], [String(items.length)])]),
      h.ul(
        [h.Class(styles.cards)],
        items.map(item => card(model, item, h)),
      ),
    ],
  )
}

const sheet = (model: Model, h: HtmlBuilder<Message>): Html => {
  const detail = model.detail
  if (model.selected === '' || detail === null) return h.div([h.Hidden(true)], [])
  const item = detail.item
  const closed = model.columns.find(column => column.id === item.status)?.category
  const startable = closed !== 'done' && closed !== 'dropped' && closed !== 'review' && item.claim === null
  return h.aside(
    [h.Id('backlog-sheet'), h.Class(classes(styles.sheet, phoneTargets)), h.AriaLabel(`Item b:${item.id}`)],
    [
      h.div(
        [h.Class(styles.sheetHead)],
        [
          h.h3([h.Class(styles.sheetTitle)], [item.title]),
          Button.view(
            {
              label: 'Close item',
              icon: icon('close', h),
              style: IconStyle,
              onClick: Message.ClosedSheet(),
              attributes: { button: [h.Id('backlog-sheet-close')] },
            },
            h,
          ),
        ],
      ),
      h.span([h.Class(styles.muted)], [`b:${item.id} · ${item.priority} · ${item.createdBy.id}${item.external === null ? '' : ` · ${item.external.key}`}`]),
      ...(item.attention === 'none'
        ? []
        : [h.p([h.Id('backlog-attention'), h.Class(styles.note), h.Role('status')], [`${item.attention}: ${item.attentionNote ?? ''}`])]),
      h.label(
        [h.Class(styles.label), h.For('backlog-status')],
        [
          'Status',
          h.select(
            [h.Id('backlog-status'), h.Class(styles.input), h.OnChange(status => Message.Moved({ id: item.id, status }))],
            model.columns.map(column => h.option([h.Value(column.id), h.Selected(column.id === item.status)], [column.name])),
          ),
        ],
      ),
      h.div(
        [h.Class(styles.actions)],
        startable
          ? [
              Button.view(
                { label: 'Start agent', style: PrimaryStyle, onClick: Message.Started({ id: item.id }), attributes: { button: [h.Id('backlog-start')] } },
                h,
              ),
            ]
          : [],
      ),
      ...(item.body === '' ? [] : [h.p([h.Class(styles.text)], [item.body])]),
      h.section(
        [h.Class(styles.section)],
        [
          h.h4([h.Class(styles.subhead)], ['Links']),
          item.links.length === 0
            ? h.p([h.Class(styles.muted)], ['None'])
            : h.ul(
                [h.Class(styles.list)],
                item.links.map(link => h.li([h.Class(truncate)], [`${link.type} ${link.target} (${link.relation})`])),
              ),
        ],
      ),
      h.section(
        [h.Class(styles.section)],
        [
          h.h4([h.Class(styles.subhead)], ['Spent']),
          h.p(
            [h.Id('backlog-spent'), h.Class(styles.muted)],
            [`${detail.spent.calls} calls · ${detail.spent.tokens} tokens · ${cost(detail.spent.costMicros)} · ${detail.receipts.length} attempts`],
          ),
        ],
      ),
      h.section(
        [h.Class(styles.section)],
        [
          h.h4([h.Class(styles.subhead)], ['Comments']),
          h.ul(
            [h.Class(styles.list)],
            detail.comments.map(comment =>
              h.keyed('li')(comment.id, [], [h.span([h.Class(styles.muted)], [comment.author.id]), h.p([h.Class(styles.text)], [comment.body])]),
            ),
          ),
          h.form(
            [h.Class(styles.create), h.OnSubmit(Message.Commented())],
            [
              h.input([
                h.Id('backlog-comment'),
                h.Class(styles.input),
                h.Value(model.comment),
                h.Placeholder('Comment'),
                h.AriaLabel('Comment'),
                h.OnInput(value => Message.CommentDrafted({ value })),
              ]),
              Button.view({ label: 'Send', style: ActionStyle, type: 'submit', attributes: { button: [h.Id('backlog-comment-send')] } }, h),
            ],
          ),
        ],
      ),
      h.section(
        [h.Class(styles.section)],
        [
          h.h4([h.Class(styles.subhead)], ['Activity']),
          h.ul(
            [h.Class(styles.list)],
            detail.activity
              .toReversed()
              .slice(0, 30)
              .map(entry => h.keyed('li')(entry.id, [h.Class(styles.muted)], [`${entry.kind} · ${entry.actor.id} · ${entry.text}`])),
          ),
        ],
      ),
    ],
  )
}

const board = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.div(
    [
      h.Id('backlog'),
      h.Class(classes(styles.layer, phoneTargets)),
      h.Role('dialog'),
      h.AriaModal(true),
      h.AriaLabel('Board'),
      h.OnKeyDownPreventDefault(key =>
        key === 'Escape'
          ? Option.some(model.confirming !== null ? Message.AcceptCancelled() : model.selected === '' ? Message.Closed() : Message.ClosedSheet())
          : Option.none(),
      ),
    ],
    [
      h.header(
        [h.Class(styles.head)],
        [
          h.h2([h.Class(styles.title)], ['Board']),
          ...(model.available === 'on'
            ? [
                h.form(
                  [h.Class(styles.create), h.OnSubmit(Message.Created())],
                  [
                    h.input([
                      h.Id('backlog-new'),
                      h.Class(styles.input),
                      h.Value(model.draft),
                      h.Placeholder('New item'),
                      h.AriaLabel('New item title'),
                      h.OnInput(value => Message.Drafted({ value })),
                    ]),
                    Button.view({ label: 'Add', style: PrimaryStyle, type: 'submit', attributes: { button: [h.Id('backlog-add')] } }, h),
                  ],
                ),
                Button.view({ label: 'Reconcile', style: ActionStyle, onClick: Message.Reconciled(), attributes: { button: [h.Id('backlog-reconcile')] } }, h),
              ]
            : []),
          Button.view(
            { label: 'Close board', icon: icon('close', h), style: IconStyle, onClick: Message.Closed(), attributes: { button: [h.Id('backlog-close')] } },
            h,
          ),
        ],
      ),
      confirmBar(model, h),
      model.error === ''
        ? h.p([h.Id('backlog-error'), h.Hidden(true)], [])
        : h.p([h.Id('backlog-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
      model.available === 'off'
        ? h.div(
            [h.Class(styles.columns)],
            [
              h.p([h.Class(settingsNote)], ['The backlog plugin is off.']),
              Button.view({ label: 'Turn on', style: PrimaryStyle, onClick: Message.Enabled(), attributes: { button: [h.Id('backlog-enable')] } }, h),
            ],
          )
        : h.div(
            [h.Class(styles.body)],
            [
              h.div(
                [h.Class(styles.columns)],
                [
                  // No item yet: one line and the action that adds the first one.
                  ...(model.items.length === 0
                    ? [
                        h.div(
                          [h.Id('backlog-empty'), h.Class(styles.emptyBoard)],
                          [
                            h.p([h.Class(settingsNote)], ['No item yet.']),
                            Button.view(
                              {
                                label: 'Add an item',
                                style: PrimaryStyle,
                                onClick: Message.AddAsked(),
                                attributes: { button: [h.Id('backlog-add-empty'), h.Class(pressable)] },
                              },
                              h,
                            ),
                          ],
                        ),
                      ]
                    : []),
                  ...model.columns.map(column => columnView(model, column, h)),
                ],
              ),
              sheet(model, h),
            ],
          ),
    ],
  )

const view = defineView<Model, Message>((model, h) => (model.open ? board(model, h) : h.div([h.Hidden(true)], [])))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
