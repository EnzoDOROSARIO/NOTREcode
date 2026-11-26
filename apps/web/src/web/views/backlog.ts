import type * as Contracts from '@maocode/backlog/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { css } from '../design/css.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { contractValue } from './contract-value.ts'
import { placeable } from './lazy-bundle.ts'
import { ButtonStyles } from '../ui/button.ts'

const Column = contractValue<Contracts.Column>('Column')
const Item = contractValue<Contracts.Item>('Item')
const ItemDetail = contractValue<Contracts.ItemDetail>('ItemDetail')

export const Model = Schema.Struct({
  open: Schema.Boolean,
  /** `off`: the backlog plugin is not loaded; the board offers to turn it on. */
  available: Schema.Literals(['loading', 'off', 'on']),
  columns: Schema.Array(Column),
  items: Schema.Array(Item),
  /** The item the sheet shows; '' when closed. */
  selected: Schema.String,
  detail: Schema.NullOr(ItemDetail),
  dragging: Schema.String,
  draft: Schema.String,
  comment: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
  /** A move to done of an item whose review is pending, waiting for the person to accept that review. */
  confirming: Schema.NullOr(Schema.Struct({ id: Schema.String, status: Schema.String })),
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Opened: {},
  Closed: {},
  Refresh: {},
  Loaded: { columns: Schema.Array(Column), items: Schema.Array(Item) },
  Off: {},
  Failed: { message: Schema.String },
  Enabled: {},
  Selected: { id: Schema.String },
  ClosedSheet: {},
  LoadedDetail: { detail: ItemDetail },
  Moved: { id: Schema.String, status: Schema.String },
  DragStarted: { id: Schema.String },
  Dropped: { status: Schema.String },
  Drafted: { value: Schema.String },
  Created: {},
  CommentDrafted: { value: Schema.String },
  Commented: {},
  Started: { id: Schema.String },
  Reconciled: {},
  AcceptConfirmed: {},
  AcceptCancelled: {},
  /** The empty board's "Add an item": focus the new-item field in the header. */
  AddAsked: {},
  /** The new-item field has the caret (the focus Command's result). */
  AddFocused: {},
})
export type Message = typeof Message.Type

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // Runs, reviews and syncs move items on the server: the watch is the signal to read the board again.
    boardChanges: entry(
      { open: Schema.Boolean },
      {
        modelToDependencies: model => ({ open: model.open && model.available === 'on' }),
        dependenciesToStream: ({ open }) =>
          open
            ? Stream.unwrap(
                Effect.promise(() => import('@maocode/backlog/contracts')).pipe(
                  Effect.flatMap(contracts => KernelClient.use(client => Effect.succeed(client.stream(contracts.backlogWatch, {})))),
                ),
              ).pipe(
                Stream.filter(change => change._tag === 'Changed'),
                Stream.map(() => Message.Refresh()),
                Stream.catch(() => Stream.empty),
              )
            : Stream.empty,
      },
    ),
  }))

const LauncherStyle = ButtonStyles.ghost
const launcherClass = css.class({ flex: 1, minWidth: 0, justifyContent: 'flex-start' })

/** The sidebar's "Board" button. It lives with the page (not the lazy body), so the first screen never waits on it. */
export const boardLauncher = <M>(model: Model, h: HtmlBuilder<M>, open: M): Html =>
  Button.view(
    {
      label: 'Board',
      icon: icon('panel', h),
      style: LauncherStyle,
      onClick: open,
      attributes: { button: [h.Id('open-board'), h.Class(launcherClass), h.AriaExpanded(model.open), h.AriaControls('backlog')] },
    },
    h,
  )

/**
 * The kanban board: columns from `backlog.list`, drag or ←/→ to move, an item sheet with comments, activity and spend.
 * Its update and view load on first open (`backlog-body.ts`).
 */
export const Backlog = placeable(
  Bundle.lazy(
    {
      name: 'Backlog',
      Model,
      Message,
      init: () => ({
        model: {
          open: false,
          available: 'loading',
          columns: [],
          items: [],
          selected: '',
          detail: null,
          dragging: '',
          draft: '',
          comment: '',
          busy: false,
          error: '',
          confirming: null,
        },
        commands: [],
      }),
      subscriptions,
    },
    () => import('./backlog-body.ts').then(chunk => chunk.body),
  ),
)
