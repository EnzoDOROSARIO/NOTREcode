import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { copyText } from '@maocode/web-plugin/clipboard'
import { classes, inlineError, phoneTargets, settingsNote } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PanelParts, panelClasses } from '@maocode/web-plugin/panel'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { TextKit } from '@maocode/runtime-contracts/text'
import { Clock, Effect, Schema, Stream } from 'effect'
import {
  ActionResult,
  type HeldCommit,
  type LandedState,
  KindReport,
  Leftover,
  LeftoverAction,
  LeftoverDetail,
  LeftoverPreview,
  leftoversAbandon,
  leftoversInspect,
  leftoversLand,
  leftoversList,
  leftoversPreview,
  leftoversRemove,
  leftoversRescue,
} from '../contracts.ts'
import { type LeftoverReason, primaryReason, reasonLabels, reasonsOf } from '../reason.ts'

/**
 * The Leftovers panel (owner round 84; `docs/research/leftovers-panel-2026-12-07.md`): one table over every abandoned
 * copy, grouped by the reason it needs a decision or by kind, the work each holds as rows on demand, a size cell fed by
 * the Storage panel's seam, per-row Land / Abandon / Save / Remove receipts, bulk selection and a keyboard path.
 *
 * The view is thin (golden rule 12): what it shows is `leftovers.list`'s answer, the expansion is `leftovers.inspect`'s,
 * and every write is `leftovers.land`, `.abandon`, `.rescue` or `.remove` behind the receipt `leftovers.preview` built —
 * the same receipt's token is what the write takes back, so a receipt can never act on a world that moved. Grouping,
 * sorting, the reason filter, the search and the selection live in the address bar (`PanelUrl`), so a link to "safe copies
 * under this project" works and a second panel keeps its own.
 */

const groups = ['reason', 'kind', 'project'] as const
const sorts = ['size', 'age', 'name'] as const
const reasons = ['', 'unlanded', 'in-use', 'ignored-files', 'unreadable', 'safe'] as const

/** A link's value that names no option reads as the default, never as an error (the address bar is not a form). */
const oneOf = <A extends string>(allowed: ReadonlyArray<A>, value: string, fallback: A): A => allowed.find(option => option === value) ?? fallback

export const url = PanelUrl.make({
  plugin: 'leftovers',
  fields: {
    group: Schema.String,
    sort: Schema.String,
    reason: Schema.String,
    kind: Schema.String,
    q: Schema.String,
    path: Schema.String,
    selected: PanelUrl.list,
  },
  defaults: { group: 'reason', sort: 'size', reason: '', kind: '', q: '', path: '', selected: [] },
})

export const PanelMessage = UiSchema.TaggedEnum({
  Loaded: { items: Schema.Array(Leftover), kinds: Schema.Array(KindReport), asOf: Schema.Number, cached: Schema.Boolean, now: Schema.Number },
  Failed: { message: Schema.String },
  ReadUrl: {
    group: Schema.String,
    sort: Schema.String,
    reason: Schema.String,
    kind: Schema.String,
    q: Schema.String,
    path: Schema.String,
    selected: Schema.Array(Schema.String),
  },
  LoadedDetail: { id: Schema.String, detail: Schema.NullOr(LeftoverDetail) },
  Previewed: { receipt: LeftoverPreview },
  Ran: { results: Schema.Array(ActionResult) },
  PickedGroup: { value: Schema.String },
  PickedSort: { value: Schema.String },
  PickedReason: { value: Schema.String },
  Typed: { value: Schema.String },
  ToggledSelect: { id: Schema.String },
  SelectGroup: { ids: Schema.Array(Schema.String) },
  ClearedSelection: {},
  ToggledExpand: { id: Schema.String },
  Asked: { action: LeftoverAction },
  Confirmed: {},
  ClosedReceipt: {},
  Refreshed: {},
  Copied: { text: Schema.String },
  CopiedDone: {},
  Key: { key: Schema.String, editable: Schema.Boolean },
})

export class CopyPath extends Command.Service<CopyPath>()('leftovers/CopyPath', {
  args: { text: Schema.String },
  success: PanelMessage,
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ text }: { readonly text: string }) => Effect.map(copyText(text), () => PanelMessage.CopiedDone())))
}

export class LoadLeftovers extends Command.Service<LoadLeftovers>()('leftovers/Load', {
  args: { refresh: Schema.Boolean },
  success: PanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ refresh }: { readonly refresh: boolean }) =>
        Effect.gen(function* () {
          const answer = yield* client.invoke(leftoversList, { refresh })
          const now = yield* Clock.currentTimeMillis
          return PanelMessage.Loaded({ items: [...answer.items], kinds: [...answer.kinds], asOf: answer.asOf, cached: answer.cached, now })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => PanelMessage.Failed({ message: `Leftovers could not be read (${describeError(error)}).` }),
          }),
        )
    }),
  )
}

export class InspectLeftovers extends Command.Service<InspectLeftovers>()('leftovers/Inspect', {
  args: { id: Schema.String },
  success: PanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(leftoversInspect, { ids: [id] }).pipe(
          Effect.match({
            onSuccess: ({ details }) => PanelMessage.LoadedDetail({ id, detail: details[0] ?? null }),
            onFailure: error => PanelMessage.Failed({ message: `What it holds could not be read (${describeError(error)}).` }),
          }),
        )
    }),
  )
}

export class PreviewLeftovers extends Command.Service<PreviewLeftovers>()('leftovers/Preview', {
  args: { action: LeftoverAction, ids: Schema.Array(Schema.String) },
  success: PanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ action, ids }: { readonly action: LeftoverAction; readonly ids: ReadonlyArray<string> }) =>
        client.invoke(leftoversPreview, { action, ids: [...ids] }).pipe(
          Effect.match({
            onSuccess: receipt => PanelMessage.Previewed({ receipt }),
            onFailure: error => PanelMessage.Failed({ message: `The preview could not be built (${describeError(error)}).` }),
          }),
        )
    }),
  )
}

/** The one call a receipt's primary makes: its action, its ids, its token, `confirm: true`. */
export class RunLeftovers extends Command.Service<RunLeftovers>()('leftovers/Run', {
  args: { action: LeftoverAction, ids: Schema.Array(Schema.String), token: Schema.String },
  success: PanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ action, ids, token }: { readonly action: LeftoverAction; readonly ids: ReadonlyArray<string>; readonly token: string }) =>
        Effect.gen(function* () {
          const confirm = true
          const asResults = (
            outcomes: ReadonlyArray<{ readonly id: string; readonly removed: boolean; readonly message: string }>,
          ): ReadonlyArray<ActionResult> => outcomes.map(outcome => ({ id: outcome.id, done: outcome.removed, message: outcome.message }))
          switch (action) {
            case 'remove':
              return asResults(
                yield* client.invoke(leftoversRemove, { ids: [...ids], confirm, expectedToken: token }).pipe(Effect.map(({ outcomes }) => outcomes)),
              )
            case 'land':
              return yield* client.invoke(leftoversLand, { ids: [...ids], confirm, expectedToken: token }).pipe(Effect.map(({ results }) => results))
            case 'abandon':
              return yield* client.invoke(leftoversAbandon, { ids: [...ids], confirm, expectedToken: token }).pipe(Effect.map(({ results }) => results))
            case 'rescue':
              return yield* client.invoke(leftoversRescue, { ids: [...ids], confirm, expectedToken: token }).pipe(Effect.map(({ results }) => results))
          }
        }).pipe(
          Effect.match({
            onSuccess: results => PanelMessage.Ran({ results: [...results] }),
            onFailure: error => PanelMessage.Failed({ message: `That could not be done (${describeError(error)}).` }),
          }),
        )
    }),
  )
}

const styles = {
  board: css.class({ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, paddingBottom: 6 }),
  summary: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: 1.5,
    margin: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    fontVariantNumeric: 'tabular-nums',
  }),
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minWidth: 0 }),
  search: css.class({
    flex: '1 1 180px',
    minWidth: '120px',
    height: '28px',
    boxSizing: 'border-box',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { height: '44px' },
  }),
  chips: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    gap: 0.5,
    minWidth: 0,
    // A phone scrolls the filters on one row instead of wrapping them into a paragraph of chips.
    paneNarrow: { flexWrap: 'nowrap', overflowX: 'auto', maxWidth: '100%', scrollbarWidth: 'none' },
    phone: { flexWrap: 'nowrap', overflowX: 'auto', maxWidth: '100%', scrollbarWidth: 'none' },
  }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-active]': { backgroundColor: 'bg-muted', borderColor: 'border', color: 'fg', fontWeight: 'medium' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { minHeight: '44px' },
  }),
  table: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0 }),
  headRow: css.class({
    display: 'grid',
    gridTemplateColumns: '28px minmax(0, 1fr) 8.5rem 7rem 6rem 4.5rem 6.5rem',
    alignItems: 'center',
    columnGap: 2,
    paddingInline: 2,
    height: '28px',
    color: 'fg-subtle',
    fontSize: '3xs',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    paneNarrow: { display: 'none' },
    phone: { display: 'none' },
  }),
  group: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, '& + &': { marginTop: 2 } }),
  groupHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    border: 0,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: '44px' },
  }),
  groupName: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold', minWidth: 0 }),
  groupMeta: css.class({ color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  selectAll: css.class({ marginInlineStart: 'auto', color: 'fg-muted', fontSize: 'xs' }),
  row: css.class({
    boxSizing: 'border-box',
    display: 'grid',
    gridTemplateColumns: '28px minmax(0, 1fr) 8.5rem 7rem 6rem 4.5rem 6.5rem',
    alignItems: 'center',
    columnGap: 2,
    rowGap: 0.5,
    minHeight: '44px',
    paddingBlock: 1,
    paddingInline: 2,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    _hover: { backgroundColor: 'bg-hover' },
    '&[data-selected]': { backgroundColor: 'bg-muted' },
    paneNarrow: { gridTemplateColumns: '28px minmax(0, 1fr) auto', paddingInline: 1.5 },
    phone: { gridTemplateColumns: '28px minmax(0, 1fr) auto', paddingInline: 1.5, minHeight: '64px' },
  }),
  checkCell: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'center' }),
  check: css.class({ width: '16px', height: '16px', margin: 0, accentColor: 'accent', cursor: 'pointer' }),
  item: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  title: css.class({
    minWidth: 0,
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    fontWeight: 'medium',
    textAlign: 'left',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px', borderRadius: 'xs' },
  }),
  path: css.class({
    margin: 0,
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: '3xs',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  reason: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    fontSize: 'sm',
    whiteSpace: 'nowrap',
    minWidth: 0,
    // A phone stacks three facts: the name, the reason, then the counters and the size on one line.
    paneNarrow: { gridColumn: '2 / 3', gridRow: '2' },
    phone: { gridColumn: '2 / 3', gridRow: '2' },
  }),
  dot: css.class({
    flex: 'none',
    width: '7px',
    height: '7px',
    borderRadius: 'round',
    backgroundColor: 'fg-subtle',
    '&[data-reason="unlanded"]': { backgroundColor: 'warning' },
    '&[data-reason="in-use"]': { backgroundColor: 'warning' },
    '&[data-reason="ignored-files"]': { backgroundColor: 'fg' },
    '&[data-reason="unreadable"]': { backgroundColor: 'danger' },
  }),
  work: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    minWidth: 0,
    paneNarrow: { gridColumn: '2 / 3', gridRow: '3', justifySelf: 'start' },
    phone: { gridColumn: '2 / 3', gridRow: '3', justifySelf: 'start' },
  }),
  needs: css.class({ color: 'warning-ink', fontSize: '3xs' }),
  size: css.class({
    fontSize: 'sm',
    fontVariantNumeric: 'tabular-nums',
    color: 'fg',
    whiteSpace: 'nowrap',
    paneNarrow: { gridColumn: '2 / 3', gridRow: '3', justifySelf: 'end' },
    phone: { gridColumn: '2 / 3', gridRow: '3', justifySelf: 'end' },
  }),
  unknown: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  // A held copy names its holder where the verbs would be: a word, not a disabled button with no reason.
  // The verb and what it does, stacked: a phone keeps the verb (the row's decision) and drops the note for space.
  verbCell: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.25, minWidth: 0 }),
  consequence: css.class({ color: 'fg-subtle', fontSize: '3xs', whiteSpace: 'nowrap', paneNarrow: { display: 'none' }, phone: { display: 'none' } }),
  chevron: css.class({
    flex: 'none',
    color: 'fg-subtle',
    fontSize: '3xs',
    transitionProperty: 'transform',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
  }),
  chevronOpen: css.class({ transform: 'rotate(90deg)' }),
  held: css.class({ color: 'fg-muted', fontSize: 'xs', whiteSpace: 'nowrap' }),
  heldWide: css.class({ paneNarrow: { display: 'none' }, phone: { display: 'none' } }),
  age: css.class({
    fontSize: 'xs',
    color: 'fg-muted',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    paneNarrow: { display: 'none' },
    phone: { display: 'none' },
  }),
  actions: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 0.5,
    paneNarrow: { gridColumn: '3 / 4', gridRow: '1 / 3' },
    phone: { gridColumn: '3 / 4', gridRow: '1 / 3' },
  }),
  detail: css.class({ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 1.5, paddingBlock: 1, minWidth: 0 }),
  detailTable: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    fontVariantNumeric: 'tabular-nums',
    // The table stacks on a narrow pane, so it never needs a horizontal scroll: the columns become two lines.
    paneNarrow: { maxWidth: '100%' },
    phone: { maxWidth: '100%' },
  }),
  detailHead: css.class({
    paneNarrow: { display: 'none' },
    phone: { display: 'none' },
    display: 'grid',
    gridTemplateColumns: '7rem 6rem minmax(0, 1fr) 5.5rem 4.5rem 7rem',
    columnGap: 1.5,
    color: 'fg-subtle',
    fontSize: '3xs',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    paddingBlock: 0.5,
  }),
  detailRow: css.class({
    display: 'grid',
    // Dense: the subject takes the column left free between the ids and the age, whatever order the stack draws it in.
    gridAutoFlow: 'row dense',
    gridTemplateColumns: '7rem 6rem minmax(0, 1fr) 5.5rem 4.5rem 7rem',
    columnGap: 1.5,
    fontSize: 'xs',
    paddingBlock: 0.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    // Stacked inside a narrow pane: subject first, the ids and facts under it, the state at the end of the subject line.
    paneNarrow: {
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      gridTemplateAreas: '"subject state" "ids facts"',
      rowGap: 0.25,
      columnGap: 1,
      paddingBlock: 1,
    },
    phone: {
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      gridTemplateAreas: '"subject state" "ids facts"',
      rowGap: 0.25,
      columnGap: 1,
      paddingBlock: 1,
    },
  }),
  // The commit row keeps six columns on a desktop and three stacked areas on a phone: the two containers dissolve
  // (`display: contents`) so their children take the desktop columns, and become the stacked lines inside a narrow pane.
  cellSubject: css.class({ gridColumn: '3', minWidth: 0, overflow: 'hidden', paneNarrow: { gridArea: 'subject' }, phone: { gridArea: 'subject' } }),
  cellState: css.class({ gridColumn: '6', whiteSpace: 'nowrap', minWidth: 0, paneNarrow: { gridArea: 'state' }, phone: { gridArea: 'state' } }),
  cellIds: css.class({
    display: 'contents',
    paneNarrow: { display: 'flex', gap: 1, gridArea: 'ids' },
    phone: { display: 'flex', gap: 1, gridArea: 'ids' },
  }),
  cellFacts: css.class({
    display: 'contents',
    paneNarrow: { display: 'flex', gap: 1, justifyContent: 'flex-end', gridArea: 'facts' },
    phone: { display: 'flex', gap: 1, justifyContent: 'flex-end', gridArea: 'facts' },
  }),
  cellChange: css.class({ gridColumn: '1' }),
  cellCommit: css.class({ gridColumn: '2' }),
  cellAge: css.class({ gridColumn: '4' }),
  cellLines: css.class({ gridColumn: '5' }),
  pathLine: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flexWrap: 'wrap' }),
  mono: css.class({ fontFamily: 'mono', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  clip: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  blocked: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs', overflowWrap: 'anywhere' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  bar: css.class({
    position: 'sticky',
    bottom: 0,
    zIndex: 2,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 2,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    backgroundColor: 'bg-raised',
    boxShadow: 'control',
  }),
  // The summary's parts: a phone drops the read's age, keeping both facts that decide.
  sep: css.class({ color: 'fg-muted' }),
  asOf: css.class({ paneNarrow: { display: 'none' }, phone: { display: 'none' } }),
  barText: css.class({ margin: 0, fontSize: 'sm', fontVariantNumeric: 'tabular-nums', color: 'fg' }),
  spacer: css.class({ marginInlineStart: 'auto' }),
  receipt: css.class({
    position: 'sticky',
    bottom: 0,
    zIndex: 3,
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    maxHeight: '60%',
    overflowY: 'auto',
    padding: 2,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border-strong',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    phone: { maxHeight: '80%', padding: 1.5 },
  }),
  receiptHead: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }),
  receiptTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  receiptRow: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 7rem minmax(0, 1.4fr)',
    columnGap: 1.5,
    alignItems: 'baseline',
    fontSize: 'xs',
    paddingBlock: 0.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    paneNarrow: { gridTemplateColumns: 'minmax(0, 1fr)', rowGap: 0.25 },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)', rowGap: 0.25 },
  }),
  receiptFoot: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }),
  danger: css.class({ color: 'danger-ink' }),
}

const groupLabels = { reason: 'Reason', kind: 'Kind', project: 'Project' } as const
const sortLabels = { size: 'Size', age: 'Age', name: 'Name' } as const

const PanelModel = Schema.Struct({
  items: Schema.Array(Leftover),
  kinds: Schema.Array(KindReport),
  asOf: Schema.Number,
  cached: Schema.Boolean,
  now: Schema.Number,
  loaded: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
  notice: Schema.String,
  group: Schema.String,
  sort: Schema.String,
  reason: Schema.String,
  kind: Schema.String,
  q: Schema.String,
  path: Schema.String,
  selected: Schema.Array(Schema.String),
  expanded: Schema.String,
  /** What each opened row answered; `null` means its owner listed nothing it could read. */
  details: Schema.Record(Schema.String, Schema.NullOr(LeftoverDetail)),
  receipt: Schema.NullOr(LeftoverPreview),
  results: Schema.Array(ActionResult),
})

const PanelDef = Html.component({ name: 'LeftoversPanel', model: PanelModel, message: PanelMessage, events: IslandEvents })

/** The rows the filters keep: the reason chip narrows, the search reads name, path, project, kind and detail. */
const visible = (model: typeof PanelModel.Type): ReadonlyArray<Leftover> => {
  const words = model.q
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
  return model.items.filter(item => {
    const reasons = reasonsOf(item)
    if (!matchesReason(model.reason, reasons)) return false
    if (model.kind !== '' && item.kind !== model.kind) return false
    if (model.path !== '' && item.path !== model.path && item.id !== model.path) return false
    if (words.length === 0) return true
    const haystack = `${item.title} ${item.path ?? ''} ${item.project ?? ''} ${item.kind} ${item.detail}`.toLowerCase()
    return words.every(word => haystack.includes(word))
  })
}

interface RowGroup {
  readonly key: string
  readonly label: string
  readonly items: ReadonlyArray<Leftover>
}

const reasonGroupOrder = ['unlanded', 'in-use', 'ignored-files', 'unreadable', 'safe'] as const

const groupsOf = (model: typeof PanelModel.Type, items: ReadonlyArray<Leftover>): ReadonlyArray<RowGroup> => {
  const map = new Map<string, Array<Leftover>>()
  for (const item of items) {
    const key = groupKeyOf(model.group, item)
    map.set(key, [...(map.get(key) ?? []), item])
  }
  const keys = model.group === 'reason' ? reasonGroupOrder.filter(key => map.has(key)) : [...map.keys()].sort()
  return keys.map(key => ({ key, label: model.group === 'reason' ? (labelOfReason(key) ?? key) : key, items: map.get(key) ?? [] }))
}

const sorted = (model: typeof PanelModel.Type, items: ReadonlyArray<Leftover>): ReadonlyArray<Leftover> => {
  const rows = [...items]
  if (model.sort === 'size') return rows.sort((left, right) => (right.sizeBytes ?? -1) - (left.sizeBytes ?? -1))
  if (model.sort === 'age') return rows.sort((left, right) => (left.since ?? Number.MAX_SAFE_INTEGER) - (right.since ?? Number.MAX_SAFE_INTEGER))
  return rows.sort((left, right) => left.title.localeCompare(right.title))
}

const bytes = (value: number | null | undefined): string => (value === null || value === undefined ? '?' : TextKit.bytes(value))

const ageOf = (model: typeof PanelModel.Type, since: number | null | undefined, style: 'row' | 'detail' = 'detail'): string =>
  since === null || since === undefined ? '—' : TextKit.age({ now: model.now, at: since, style })

const totalOf = (items: ReadonlyArray<Leftover>): number | null => {
  const known = items.filter(item => (item.sizeBytes ?? null) !== null)
  if (known.length === 0) return null
  return known.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0)
}

const countReason = (items: ReadonlyArray<Leftover>, reason: string): number =>
  items.filter(item => (reason === 'safe' ? reasonsOf(item).length === 0 : reasonsOf(item).some(each => each === reason))).length

const detailOf = (model: typeof PanelModel.Type, id: string): LeftoverDetail | null | undefined => model.details[id]

/** The verbs a row can offer, by reason: a copy that holds work lands, one that holds files saves, else it goes. */
const verbFor = (item: Leftover, reasons: ReadonlyArray<LeftoverReason>): LeftoverAction | undefined => {
  if (reasons.includes('unlanded')) return 'land'
  if (reasons.includes('ignored-files')) return 'rescue'
  // Something is using it: the row names the holder instead of offering a verb that would be refused.
  if (reasons.includes('in-use')) return undefined
  return item.removable ? 'remove' : undefined
}

/** What a held commit's state reads, as a word: colour never carries a state alone (DESIGN rule 9). */
const landedLabels = {
  'durable-ref': 'on a bookmark',
  content: 'landed by content',
  'other-copy': 'other copy only',
  no: 'local only',
  unknown: '?',
} satisfies Record<LandedState, string>

const landedLabel = (commit: HeldCommit): string => (commit.pushed ? 'pushed' : landedLabels[commit.landed])

/** Whether the reason chip keeps a row: `safe` matches the absence of every reason, any other matches one of them. */
const matchesReason = (wanted: string, reasons: ReadonlyArray<LeftoverReason>): boolean => {
  if (wanted === '') return true
  if (wanted === 'safe') return reasons.length === 0
  return reasons.some(reason => reason === wanted)
}

/** Every reason's words, keyed as text: a group key from the address bar reads as a label without a cast. */
const reasonLabelOf = new Map<string, string>(Object.entries(reasonLabels))

const labelOfReason = (key: string): string | undefined => reasonLabelOf.get(key)

/** The group a row falls in: the reason it groups under, its kind, or its project. */
const groupKeyOf = (group: string, item: Leftover): string => {
  if (group === 'kind') return item.kind
  if (group === 'project') return item.project ?? 'No project'
  return primaryReason(item)
}

/** What an opened row says: the commits and files when they arrived, and the one line that explains a doubt. */
/** The one line a row says while it has no detail, or a doubt instead of one. */
const detailBody = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, detail: LeftoverDetail | null | undefined) => {
  if (detail === undefined) return h.p.class(styles.note).children(model.busy ? 'Reading what it holds…' : 'What it holds is read when the row opens.')
  if (detail === null) return h.p.class(styles.note).children('Its owner listed nothing it could read.')
  return h.p.class(styles.blocked).children(detail.error ?? 'Its owner could not read what it holds.')
}

const reasonChip = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, value: string, label: string, count: number) =>
  h.button
    .key(`chip-${value === '' ? 'all' : value}`)
    .attr('type', 'button')
    .attr('data-reason-filter', value)
    .attr('data-active', model.reason === value ? '' : undefined)
    .attr('aria-pressed', model.reason === value ? 'true' : 'false')
    .class(styles.chip)
    .on('click', () => PanelMessage.PickedReason({ value }))
    .children(`${label} ${String(count)}`)

/** The row's own action: the one verb its reason points at, then the expansion. Remove only when nothing is at stake. */
const rowActions = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, item: Leftover) => {
  const reasons = reasonsOf(item)
  const verb = verbFor(item, reasons)
  if (verb === undefined)
    return h.div.class(styles.actions).children(
      Button(h, { props: { type: 'button' }, onPress: PanelMessage.ToggledExpand({ id: model.expanded === item.id ? '' : item.id }) })
        .attr('data-row-action', 'expand')
        .attr('aria-label', `What ${item.title} holds`)
        .attr('aria-expanded', model.expanded === item.id ? 'true' : 'false')
        .class(classes(buttonClasses.iconSm, phoneTargets))
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.dots)),
    )
  const label = { land: 'Land', abandon: 'Abandon', rescue: 'Save', remove: 'Remove' }[verb]
  // Quiet, visible, and in the row: what the verb does, because the difference between Land and Remove is the whole job.
  const consequence = {
    land: 'keeps a bookmark',
    abandon: 'undoable',
    rescue: 'copies them out',
    remove: 'cannot be undone',
  }[verb]
  return h.div.class(styles.actions).children(
    h.span.class(styles.verbCell).children(
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PanelMessage.Asked({ action: verb }) })
        .attr('data-row-action', verb)
        .attr('aria-label', `${label} ${item.title}: opens a preview first`)
        .class(classes(verb === 'remove' ? buttonClasses.dangerGhost : buttonClasses.ghostSm, phoneTargets))
        .children(label),
      h.span.attr('data-consequence', verb).class(styles.consequence).children(consequence),
    ),
    Button(h, { props: { type: 'button' }, onPress: PanelMessage.ToggledExpand({ id: model.expanded === item.id ? '' : item.id }) })
      .attr('data-row-action', 'expand')
      .attr('aria-label', `What ${item.title} holds`)
      .attr('aria-expanded', model.expanded === item.id ? 'true' : 'false')
      .class(classes(buttonClasses.iconSm, phoneTargets))
      .children(h.span.attr('aria-hidden', 'true').class(iconMasks.dots)),
  )
}

const commitRows = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, detail: LeftoverDetail) =>
  h.div.class(styles.detailTable).children(
    h.div
      .class(styles.detailHead)
      .children(
        h.span.children('Change'),
        h.span.children('Commit'),
        h.span.children('Subject'),
        h.span.children('Age'),
        h.span.children('Lines'),
        h.span.children('State'),
      ),
    ...detail.commits.map(commit =>
      h.div
        .key(commit.changeId)
        .attr('data-commit', commit.changeId)
        .attr('data-table-row', '')
        .class(styles.detailRow)
        .children(
          h.span
            .class(styles.cellIds)
            .children(
              h.span.class(classes(styles.mono, styles.cellChange)).attr('data-tip', commit.changeId).children(commit.changeId.slice(0, 12)),
              h.span.class(classes(styles.mono, styles.cellCommit)).children(commit.commitId.slice(0, 12)),
            ),
          h.span
            .class(styles.cellFacts)
            .children(
              h.span.class(styles.cellAge).children(ageOf(model, commit.at, 'row')),
              h.span.class(styles.cellLines).children(`+${String(commit.insertions)} −${String(commit.deletions)}`),
            ),
          h.span.class(styles.cellSubject).children(h.span.class(styles.clip).attr('data-tip', commit.description).children(commit.description)),
          h.span.class(styles.cellState).attr('data-landed', commit.landed).children(landedLabel(commit)),
        ),
    ),
  )

const fileRows = (h: Html.H<typeof PanelMessage.Type>, files: LeftoverDetail['files']) =>
  h.div.class(styles.detailTable).children(
    h.div
      .class(styles.detailHead)
      .children(
        h.span.children('Ignored file'),
        h.span.children('Size'),
        h.span.children(''),
        h.span.children(''),
        h.span.children(''),
        h.span.children('Sensitive'),
      ),
    ...files.map(file =>
      h.div
        .key(file.path)
        .attr('data-ignored-file', file.path)
        .attr('data-table-row', '')
        .class(styles.detailRow)
        .children(
          h.span.class(styles.clip).attr('data-tip', file.path).children(file.path),
          h.span.children(bytes(file.sizeBytes)),
          h.span.children(''),
          h.span.children(''),
          h.span.children(''),
          h.span.children(file.looksSecret ? 'name looks secret' : ''),
        ),
    ),
  )

const detailView = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, item: Leftover) => {
  const detail = detailOf(model, item.id)
  return h.div
    .attr('data-leftover-detail', item.id)
    .class(styles.detail)
    .children(
      item.path === null || item.path === undefined
        ? null
        : h.span.children(
            h.p.class(styles.path).attr('data-tip', item.path).children(item.path),
            Button(h, { props: { type: 'button' }, onPress: PanelMessage.Copied({ text: item.path }) })
              .attr('data-row-action', 'copy-path')
              .class(classes(buttonClasses.ghostSm, phoneTargets))
              .children('Copy path'),
          ),
      detail === undefined || detail === null || detail.error !== null
        ? detailBody(h, model, detail)
        : [
            detail.commits.length === 0 ? h.p.class(styles.note).children('No commit that nothing else keeps.') : commitRows(h, model, detail),
            detail.files.length === 0 ? null : fileRows(h, detail.files),
            (item.blockers ?? []).length === 0
              ? null
              : h.div.children(...(item.blockers ?? []).map((blocker, index) => h.p.key(String(index)).class(styles.blocked).children(blocker.message))),
          ],
    )
}

const rowView = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, item: Leftover) => {
  const reasons = reasonsOf(item)
  const reason = primaryReason(item)
  const hasSize = (item.sizeBytes ?? null) !== null
  const open = model.expanded === item.id
  return h.div
    .key(item.id)
    .attr('data-leftover', item.id)
    .attr('data-reason', reason)
    .attr('data-selected', model.selected.includes(item.id) ? '' : undefined)
    .attr('role', 'row')
    .class(styles.row)
    .children(
      h.div.class(styles.checkCell).children(
        h.input
          .attr('type', 'checkbox')
          .attr('data-select', item.id)
          .attr('aria-label', `Select ${item.title}`)
          .attr('checked', model.selected.includes(item.id) ? '' : undefined)
          .class(styles.check)
          .on('change', () => PanelMessage.ToggledSelect({ id: item.id })),
      ),
      h.div.class(styles.item).children(
        h.button
          .attr('type', 'button')
          .attr('data-leftover-title', item.id)
          .attr('data-tip', item.title)
          .attr('aria-expanded', open ? 'true' : 'false')
          .class(styles.title)
          .on('click', () => PanelMessage.ToggledExpand({ id: open ? '' : item.id }))
          .children(
            h.span
              .attr('aria-hidden', 'true')
              .class(classes(styles.chevron, open ? styles.chevronOpen : false))
              .children('▸'),
            item.title,
          ),
        h.p
          .class(styles.path)
          .attr('data-tip', item.path ?? '')
          .children(`${item.kind} · ${item.path ?? item.detail}`),
      ),
      h.span
        .attr('data-leftover-reason', reason)
        .class(styles.reason)
        .children(
          h.span.attr('aria-hidden', 'true').class(styles.dot).attr('data-reason', reason),
          reasonLabels[reason],
          reasons.length > 1 ? h.span.class(styles.groupMeta).children(` +${String(reasons.length - 1)}`) : [],
          item.inUse === null || item.inUse === undefined
            ? []
            : h.span.attr('data-leftover-held', '').class(classes(styles.held, styles.heldWide)).children(`· ${item.inUse.by}`),
        ),
      h.span
        .attr('data-leftover-work', '')
        .class(styles.work)
        .children(
          (item.commits ?? 0) === 0 && (item.ignoredFiles ?? 0) === 0
            ? '—'
            : `${TextKit.plural({ count: item.commits ?? 0, one: 'commit' })} · ${TextKit.plural({ count: item.ignoredFiles ?? 0, one: 'file' })}`,
        ),
      h.span
        .attr('data-leftover-size', hasSize ? String(item.sizeBytes) : 'unknown')
        .class(classes(styles.size, hasSize ? false : styles.unknown))
        .attr('data-tip', hasSize ? '' : 'Nothing measured it: the Storage panel is off')
        .attr('aria-label', hasSize ? undefined : 'Not measured')
        .children(hasSize ? bytes(item.sizeBytes) : 'not measured'),
      h.span.class(styles.age).children(ageOf(model, item.since, 'row')),
      rowActions(h, model, item),
      model.expanded === item.id ? detailView(h, model, item) : [],
    )
}

const receiptView = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type, receipt: LeftoverPreview) => {
  const verb = { land: 'Land', abandon: 'Abandon', remove: 'Remove', rescue: 'Save files' }[receipt.action]
  const primary = {
    land: `Land ${String(receipt.counts.will)} commit${receipt.counts.will === 1 ? '' : 's'}`,
    abandon: `Abandon ${String(receipt.counts.will)} commit${receipt.counts.will === 1 ? '' : 's'}`,
    rescue: `Save ${String(receipt.counts.will)} file set${receipt.counts.will === 1 ? '' : 's'}`,
    remove: `Remove ${String(receipt.counts.will)} ${receipt.counts.will === 1 ? 'copy' : 'copies'}`,
  }[receipt.action]
  return h.div
    .attr('data-receipt', receipt.action)
    .attr('role', 'region')
    .attr('aria-label', `${verb} receipt`)
    .class(styles.receipt)
    .children(
      h.div
        .class(styles.receiptHead)
        .children(
          h.h3.class(styles.receiptTitle).children(primary),
          h.span
            .class(styles.groupMeta)
            .children(
              [
                receipt.bytes === null ? null : `${bytes(receipt.bytes)} freed`,
                receipt.counts.blocked === 0 ? null : `${String(receipt.counts.blocked)} blocked`,
                receipt.counts.skipped === 0 ? null : `${String(receipt.counts.skipped)} already gone`,
              ]
                .filter((line): line is string => line !== null)
                .join(' · '),
            ),
        ),
      receipt.blocked === null ? [] : h.p.class(styles.blocked).children(receipt.blocked),
      h.div.class(styles.detailTable).children(
        ...receipt.items.map(item =>
          h.div
            .key(item.id)
            .attr('data-receipt-item', item.id)
            .attr('data-outcome', item.outcome)
            .class(styles.receiptRow)
            .children(
              h.span.class(styles.clip).children(item.title),
              h.span
                .class(styles.groupMeta)
                .children(`${TextKit.plural({ count: item.commits, one: 'commit' })} · ${TextKit.plural({ count: item.files, one: 'file' })}`),
              h.span.class(item.outcome === 'blocked' ? styles.danger : styles.note).children(item.note ?? `${bytes(item.bytes)} freed`),
            ),
        ),
      ),
      receipt.action === 'abandon'
        ? h.p.class(styles.note).children('Reversible: the repository’s own operation log brings these commits back (Undo, or vcs.undo).')
        : [],
      receipt.action === 'remove'
        ? h.p.class(styles.note).children('Cannot be undone. A copy that still holds work cannot run this: land or abandon it first.')
        : [],
      receipt.action === 'rescue' ? h.p.class(styles.note).children('Copies the ignored files to the installation’s rescued folder, keeping their paths.') : [],
      h.div.class(styles.receiptFoot).children(
        Button(h, { props: { type: 'button', disabled: model.busy || receipt.counts.will === 0 }, onPress: PanelMessage.Confirmed() })
          .attr('data-receipt-run', receipt.action)
          .class(classes(receipt.action === 'remove' ? buttonClasses.danger : buttonClasses.secondarySm, phoneTargets))
          .children(receipt.counts.will === 0 ? 'Nothing to do' : primary),
        Button(h, { props: { type: 'button' }, onPress: PanelMessage.ClosedReceipt() })
          .attr('data-receipt-cancel', '')
          .class(classes(buttonClasses.ghostSm, phoneTargets))
          .children('Cancel'),
        h.span.class(styles.spacer).children(h.span.class(styles.note).children('Esc closes this')),
      ),
    )
}

const selectionBar = (h: Html.H<typeof PanelMessage.Type>, model: typeof PanelModel.Type) => {
  const chosen = model.items.filter(item => model.selected.includes(item.id))
  const known = totalOf(chosen)
  const safe = chosen.filter(item => reasonsOf(item).length === 0).length
  const action = (verb: LeftoverAction, label: string) =>
    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PanelMessage.Asked({ action: verb }) })
      .attr('data-bulk-action', verb)
      .class(classes(verb === 'remove' ? buttonClasses.dangerGhost : buttonClasses.ghostSm, phoneTargets))
      .children(label)
  return h.div
    .attr('data-selection-bar', '')
    .attr('role', 'toolbar')
    .attr('aria-label', 'Selection')
    .class(styles.bar)
    .children(
      h.p
        .class(styles.barText)
        .children(`${String(chosen.length)} selected${known === null ? '' : ` · ${bytes(known)}`}${safe === chosen.length ? ' · all safe' : ''}`),
      action('land', 'Land…'),
      action('abandon', 'Abandon…'),
      action('rescue', 'Save files…'),
      action('remove', 'Remove…'),
      h.span.class(styles.spacer).children(
        Button(h, { props: { type: 'button' }, onPress: PanelMessage.ClearedSelection() })
          .attr('data-bulk-action', 'clear')
          .class(classes(buttonClasses.ghostSm, phoneTargets))
          .children('Clear'),
      ),
    )
}

/**
 * The panel's keys: `j`/`k` walk the rows, `x` selects the open one, `a` selects the group, `l`/`d`/`r` open the receipt
 * for the selection (never act), `Esc` closes the receipt or the row. Typed inside a field, no key is ours.
 */
const keyOf = (model: typeof PanelModel.Type, rows: ReadonlyArray<Leftover>, key: string, editable: boolean): typeof PanelMessage.Type | undefined => {
  if (editable) return undefined
  const index = rows.findIndex(item => item.id === model.expanded)
  const move = (by: number) => {
    if (rows.length === 0) return undefined
    const next = Math.min(rows.length - 1, Math.max(0, (index === -1 ? 0 : index) + by))
    const target = rows[next]
    return target === undefined ? undefined : PanelMessage.ToggledExpand({ id: target.id })
  }
  switch (key) {
    case 'j':
    case 'ArrowDown':
      return move(1)
    case 'k':
    case 'ArrowUp':
      return move(-1)
    case 'x':
    case ' ':
      return model.expanded === '' ? undefined : PanelMessage.ToggledSelect({ id: model.expanded })
    case 'a':
      return PanelMessage.SelectGroup({ ids: rows.map(item => item.id) })
    case 'l':
      return model.selected.length === 0 ? undefined : PanelMessage.Asked({ action: 'land' })
    case 'd':
      return model.selected.length === 0 ? undefined : PanelMessage.Asked({ action: 'abandon' })
    case 'r':
      return model.selected.length === 0 ? undefined : PanelMessage.Asked({ action: 'remove' })
    case 'Escape':
      return model.receipt !== null ? PanelMessage.ClosedReceipt() : model.expanded === '' ? undefined : PanelMessage.ToggledExpand({ id: '' })
    default:
      return undefined
  }
}

export const PanelNoDeps = PanelDef.make({
  init: $ =>
    $.set({
      items: [],
      kinds: [],
      asOf: 0,
      cached: false,
      now: 0,
      loaded: false,
      busy: false,
      error: '',
      notice: '',
      group: 'reason',
      sort: 'size',
      reason: '',
      kind: '',
      q: '',
      path: '',
      selected: [],
      expanded: '',
      details: {},
      receipt: null,
      results: [],
    }).run(
      url.load(values => PanelMessage.ReadUrl(values)),
      LoadLeftovers.make({ refresh: false }),
    ),
  update: {
    Loaded: ($, { items, kinds, asOf, cached, now }) => $.evolve({ items, kinds, asOf, cached, now, loaded: true, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message, busy: false }),
    ReadUrl: ($, values) =>
      $.evolve({
        group: oneOf(groups, values.group, 'reason'),
        sort: oneOf(sorts, values.sort, 'size'),
        reason: oneOf(reasons, values.reason, ''),
        kind: values.kind,
        q: values.q,
        path: values.path,
        selected: [...values.selected],
      }),
    LoadedDetail: ($, { id, detail }) => $.evolve({ details: { ...$.model.details, [id]: detail }, busy: false }),
    Previewed: ($, { receipt }) => $.evolve({ receipt, busy: false, error: '' }),
    Ran: ($, { results }) =>
      $.evolve({
        results,
        receipt: null,
        busy: false,
        selected: [],
        notice: results.every(result => result.done) ? `${String(results.length)} done.` : (results.find(result => !result.done)?.message ?? ''),
      }).run(LoadLeftovers.make({ refresh: true })),
    PickedGroup: ($, { value }) => {
      const group = oneOf(groups, value, 'reason')
      return $.evolve({ group }).run(url.save({ group }))
    },
    PickedSort: ($, { value }) => {
      const sort = oneOf(sorts, value, 'size')
      return $.evolve({ sort }).run(url.save({ sort }))
    },
    PickedReason: ($, { value }) => {
      const reason = oneOf(reasons, value, '')
      return $.evolve({ reason }).run(url.save({ reason }))
    },
    Typed: ($, { value }) => $.evolve({ q: value }).run(url.save({ q: value })),
    ToggledSelect: ($, { id }) => {
      const selected = $.model.selected.includes(id) ? $.model.selected.filter(each => each !== id) : [...$.model.selected, id]
      return $.evolve({ selected }).run(url.save({ selected }))
    },
    SelectGroup: ($, { ids }) => {
      const selected = [...new Set([...$.model.selected, ...ids])]
      return $.evolve({ selected }).run(url.save({ selected }))
    },
    ClearedSelection: $ => $.evolve({ selected: [] }).run(url.save({ selected: [] })),
    ToggledExpand: ($, { id }) => {
      if (id === '') return $.evolve({ expanded: '' })
      return $.evolve({ expanded: id, busy: true }).run(InspectLeftovers.make({ id }))
    },
    Asked: ($, { action }) => {
      const ids = $.model.selected.length > 0 ? $.model.selected : $.model.expanded === '' ? [] : [$.model.expanded]
      if (ids.length === 0) return $.evolve({ notice: 'Select a copy first, or open one.' })
      return $.evolve({ busy: true, notice: '' }).run(PreviewLeftovers.make({ action, ids }))
    },
    Confirmed: $ => {
      const receipt = $.model.receipt
      if (receipt === null) return $.evolve({ busy: false })
      const ids = receipt.items.filter(item => item.outcome === 'will').map(item => item.id)
      return $.evolve({ busy: true }).run(RunLeftovers.make({ action: receipt.action, ids, token: receipt.token }))
    },
    ClosedReceipt: $ => $.evolve({ receipt: null, busy: false }),
    Refreshed: $ => $.evolve({ busy: true, error: '' }).run(LoadLeftovers.make({ refresh: true })),
    Copied: ($, { text }) => $.evolve({ notice: '' }).run(CopyPath.make({ text })),
    CopiedDone: $ => $.evolve({ notice: 'Path copied.' }),
    Key: $ => $.evolve({}),
  },
  subscriptions: () => [Subscription.make('leftoversUrl', url.changes.pipe(Stream.map(values => PanelMessage.ReadUrl(values))))],
  view: (h, model) => {
    const rows = sorted(model, visible(model))
    const groups = groupsOf(model, rows)
    const safe = model.items.filter(item => reasonsOf(item).length === 0)
    const unread = model.kinds.filter(kind => kind.state !== 'ok')
    const asOf = model.asOf === 0 ? '' : TextKit.age({ now: model.now, at: model.asOf, style: 'detail' })
    const empty = model.q === '' && model.reason === ''
    return h.section
      .attr('data-panel-page', '')
      .attr('data-leftovers-panel', '')
      .attr('aria-label', 'Leftovers')
      .attr('aria-busy', String(!model.loaded || model.busy))
      .class(classes(panelClasses.page, styles.board))
      .on('keydown', ({ key, editable }) => keyOf(model, rows, key, editable))
      .children(
        PanelParts.header(h, {
          title: 'Leftovers',
          count: model.loaded ? model.items.length : undefined,
          actions: [
            SelectField(h, {
              key: 'leftovers-group',
              props: {
                id: 'leftovers-group',
                label: 'Group',
                value: model.group,
                options: Object.entries(groupLabels).map(([value, label]) => ({ value, label })),
              },
              onEmit: ({ value }) => PanelMessage.PickedGroup({ value }),
            }),
            SelectField(h, {
              key: 'leftovers-sort',
              props: {
                id: 'leftovers-sort',
                label: 'Sort',
                value: model.sort,
                options: Object.entries(sortLabels).map(([value, label]) => ({ value, label })),
              },
              onEmit: ({ value }) => PanelMessage.PickedSort({ value }),
            }),
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PanelMessage.Refreshed() })
              .attr('data-leftovers-action', 'refresh')
              .class(classes(buttonClasses.ghostSm, phoneTargets))
              .children(model.busy ? 'Scanning…' : 'Rescan'),
          ],
        }),
        h.p
          .attr('data-leftovers-summary', '')
          .class(styles.summary)
          .children(
            model.loaded
              ? [
                  h.span.key('decide').children(`${String(model.items.length - safe.length)} to decide`),
                  h.span
                    .key('free')
                    .class(styles.sep)
                    .children(` · ${TextKit.plural({ count: safe.length, one: 'safe copy', many: 'safe copies' })} · ${bytes(totalOf(safe))} free`),
                  asOf === ''
                    ? null
                    : h.span
                        .key('asof')
                        .class(classes(styles.sep, styles.asOf))
                        .children(` · as of ${TextKit.age({ now: model.now, at: model.asOf, style: 'row' })}${model.cached ? ' (cached)' : ''}`),
                ]
              : 'Reading what the installation no longer needs…',
          ),
        model.error === '' ? [] : h.p.attr('role', 'alert').class(classes(settingsNote, inlineError)).children(model.error),
        model.notice === '' ? [] : h.p.attr('data-leftovers-notice', '').attr('role', 'status').class(settingsNote).children(model.notice),
        h.div.class(styles.toolbar).children(
          h.input
            .attr('type', 'search')
            .attr('data-leftovers-search', '')
            .attr('aria-label', 'Search leftovers')
            .attr('placeholder', 'Search name, path, project')
            .attr('value', model.q)
            .class(styles.search)
            .on('input', ({ value }: { readonly value: string }) => PanelMessage.Typed({ value })),
          h.div.class(styles.chips).children(
            reasonChip(h, model, '', 'All', model.items.length),
            ...(
              [
                ['unlanded', 'Holds work'],
                ['in-use', 'In use'],
                ['ignored-files', 'Ignored files'],
                ['unreadable', 'Unreadable'],
                ['safe', 'Safe'],
              ] as const
            ).flatMap(([value, label]) => {
              const count = countReason(model.items, value)
              // A filter that would show nothing is noise; the chip a link selected stays, so the URL still reads.
              if (count === 0 && model.reason !== value) return []
              return [reasonChip(h, model, value, label, count)]
            }),
          ),
        ),
        !model.loaded
          ? [...Array(6)].map((_, index) =>
              h.div
                .key(`skeleton-${String(index)}`)
                .attr('data-leftover-skeleton', '')
                .class(styles.row)
                .children(h.span.class(styles.note).children('Reading…')),
            )
          : rows.length === 0
            ? PanelParts.empty(h, {
                title: empty ? 'Nothing left over.' : 'No leftovers match.',
                text: empty ? undefined : 'Clear the filters to see the rest.',
                action: empty ? undefined : { label: 'Clear filters', onPress: PanelMessage.PickedReason({ value: '' }) },
              })
            : h.div
                .key('groups')
                .class(styles.table)
                .attr('role', 'table')
                .attr('aria-label', 'Leftovers')
                .children(
                  h.div.class(styles.headRow).attr('role', 'row').children(
                    h.span.attr('role', 'columnheader').children(''), // the checkbox column
                    h.span.attr('role', 'columnheader').children('Item'),
                    h.span.attr('role', 'columnheader').children('Reason'),
                    h.span.attr('role', 'columnheader').children('Work'),
                    h.span.attr('role', 'columnheader').children('Size'),
                    h.span.attr('role', 'columnheader').children('Age'),
                    h.span.attr('role', 'columnheader').attr('data-align', 'end').children('Actions'),
                  ),
                  ...groups.map(group =>
                    h.div
                      .key(group.key)
                      .attr('data-leftover-group', group.key)
                      .class(styles.group)
                      .children(
                        h.button
                          .attr('type', 'button')
                          .attr('data-group-header', group.key)
                          .attr('aria-label', `Select all ${String(group.items.length)} in ${group.label}`)
                          .class(styles.groupHead)
                          .on('click', () => PanelMessage.SelectGroup({ ids: group.items.map(item => item.id) }))
                          .children(
                            h.h3.class(styles.groupName).children(group.label),
                            h.span.class(styles.groupMeta).children(`${String(group.items.length)} · ${bytes(totalOf(group.items))}`),
                            group.items.length === 1 ? [] : h.span.class(styles.selectAll).children('Select all'),
                          ),
                        ...group.items.map(item => rowView(h, model, item)),
                      ),
                  ),
                ),
        model.selected.length === 0 ? [] : selectionBar(h, model),
        model.receipt === null ? [] : receiptView(h, model, model.receipt),
        unread.length === 0
          ? []
          : h.div.children(
              ...unread.map(kind =>
                h.p
                  .key(kind.kind)
                  .attr('data-kind', kind.kind)
                  .attr('data-kind-state', kind.state)
                  .class(styles.note)
                  .children(`${kind.kind} · ${kind.state}${kind.message === null ? '' : `: ${kind.message}`}`),
              ),
            ),
      )
  },
})

export const LeftoversPanel = PanelNoDeps.pipe(
  Component.provide([CopyPath.layer, LoadLeftovers.layer, InspectLeftovers.layer, PreviewLeftovers.layer, RunLeftovers.layer]),
)

export const LeftoversPanelEvents = IslandEvents

export default { component: LeftoversPanel, events: LeftoversPanelEvents } satisfies IslandModule
