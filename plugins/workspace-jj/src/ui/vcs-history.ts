import { Command, Component, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams, PluginUrl } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, phoneTargets, settingsNote, srOnly, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Clock, Effect, Option, Schema } from 'effect'
import { workspacesList } from '../contracts.ts'
import { VcsFileChange, VcsKind, VcsLandmark, type VcsGraphLink, VcsRevision, vcsFetch, vcsLog, vcsPush, vcsShow, vcsUndo } from '../vcs-contracts.ts'

/**
 * The History panel (owner round 4, item 11): DSH's Jujutsu page for a jj or git repository. A header row with the
 * repository picker and Fetch, Push, Undo and Refresh; the landmark chips (Current, the remote trunk, the trunk, Default)
 * that select their revision; then one row per revision — its lane graph, its workspaces and bookmarks, its description
 * (or a muted "No changes" for an empty one) and its age. Selecting a row reads its whole description and its files.
 *
 * A thin view: the revisions, their lanes and the landmarks come from `vcs.log`, a row's details from `vcs.show`, and
 * every button is an operation (`vcs.fetch`, `vcs.push`, `vcs.undo`). The panel's own state is which repository, the
 * selection, the search text and the revset typed in Filter, per panel instance.
 */

const Log = Schema.Struct({
  root: Schema.String,
  vcs: VcsKind,
  revset: Schema.String,
  revisions: Schema.Array(VcsRevision),
  truncated: Schema.Boolean,
  landmarks: Schema.Array(VcsLandmark),
})
type Log = typeof Log.Type

const Detail = Schema.Struct({ changeId: Schema.String, description: Schema.String, files: Schema.Array(VcsFileChange) })
type Detail = typeof Detail.Type

/** A repository the picker offers: this installation's own root first, then each thread workspace. */
const RootOption = Schema.Struct({ root: Schema.String, label: Schema.String })
type RootOption = typeof RootOption.Type

/** A refusal or failure in the page's words, and the one next step when the operation named one. */
const Problem = Schema.Struct({ message: Schema.String, hint: Schema.String })
type Problem = typeof Problem.Type

const Hinted = Schema.Struct({ hint: Schema.String })
const problemOf = (error: unknown): Problem => ({
  message: describeError(error),
  hint: Option.match(Schema.decodeUnknownOption(Hinted)(error), { onNone: () => '', onSome: hinted => hinted.hint }),
})

const Write = Schema.Literals(['fetch', 'push', 'undo'])
type Write = typeof Write.Type

export const VcsHistoryMessage = UiSchema.TaggedEnum({
  Loaded: { log: Log, now: Schema.Number },
  LoadFailed: { problem: Problem },
  RootsLoaded: { roots: Schema.Array(RootOption) },
  ClickedRefresh: {},
  PickedRoot: { root: Schema.String },
  ClickedLandmark: { changeId: Schema.String },
  ClickedRow: { changeId: Schema.String },
  Shown: { detail: Detail },
  ShowFailed: { changeId: Schema.String, problem: Problem },
  Scrolled: {},
  ClickedWrite: { write: Write },
  CancelledPush: {},
  Wrote: { write: Write, output: Schema.String },
  WriteFailed: { problem: Problem },
  ToggledSearch: {},
  TypedSearch: { query: Schema.String },
  ToggledFilter: {},
  TypedRevset: { revset: Schema.String },
  AppliedRevset: {},
})

/**
 * The revision graph of the panel's repository: the root the picker named, else the panel's thread workspace
 * (`IslandParams['threadId']`), else the installation's workspace root. An empty `revset` reads the current view.
 */
export class LoadLog extends Command.Service<LoadLog>()('vcs-history/LoadLog', {
  args: { root: Schema.NullOr(Schema.String), revset: Schema.String },
  success: VcsHistoryMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const thread = params['threadId'] ?? ''
      const located = (root: string | null) => {
        if (root !== null) return { root }
        return thread === '' ? {} : { thread }
      }
      return ({ root, revset }: { readonly root: string | null; readonly revset: string }) =>
        client.invoke(vcsLog, revset.trim() === '' ? located(root) : { ...located(root), revset: revset.trim() }).pipe(
          Effect.flatMap(log => Effect.map(Clock.currentTimeMillis, now => VcsHistoryMessage.Loaded({ log, now }))),
          Effect.catch(error => Effect.succeed(VcsHistoryMessage.LoadFailed({ problem: problemOf(error) }))),
        )
    }),
  )
}

/** The repositories the picker offers: the thread workspaces this installation recorded. */
export class LoadRoots extends Command.Service<LoadRoots>()('vcs-history/LoadRoots', { args: {}, success: VcsHistoryMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(workspacesList, {}).pipe(
          Effect.map(workspaces => VcsHistoryMessage.RootsLoaded({ roots: workspaces.map(workspace => ({ root: workspace.path, label: workspace.name })) })),
          // The picker without workspaces still offers the repository the log read.
          Effect.catch(() => Effect.succeed(VcsHistoryMessage.RootsLoaded({ roots: [] }))),
        )
    }),
  )
}

/** One revision's whole description and files. */
export class ShowRevision extends Command.Service<ShowRevision>()('vcs-history/ShowRevision', {
  args: { root: Schema.String, changeId: Schema.String },
  success: VcsHistoryMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ root, changeId }: { readonly root: string; readonly changeId: string }) =>
        client.invoke(vcsShow, { root, revision: changeId }).pipe(
          Effect.map(shown => VcsHistoryMessage.Shown({ detail: { changeId, description: shown.description, files: shown.files } })),
          Effect.catch(error => Effect.succeed(VcsHistoryMessage.ShowFailed({ changeId, problem: problemOf(error) }))),
        )
    }),
  )
}

/** Fetch, Push or Undo, on the repository the log read: each a write the person asked for by pressing its button. */
export class RunWrite extends Command.Service<RunWrite>()('vcs-history/RunWrite', { args: { write: Write, root: Schema.String }, success: VcsHistoryMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const invoke = (write: Write, root: string) => {
        if (write === 'fetch') return client.invoke(vcsFetch, { root })
        if (write === 'push') return client.invoke(vcsPush, { root, confirm: true })
        return client.invoke(vcsUndo, { root })
      }
      return ({ write, root }: { readonly write: Write; readonly root: string }) =>
        invoke(write, root).pipe(
          Effect.map(written => VcsHistoryMessage.Wrote({ write, output: written.output })),
          Effect.catch(error => Effect.succeed(VcsHistoryMessage.WriteFailed({ problem: problemOf(error) }))),
        )
    }),
  )
}

const strokes = [
  css.class({ stroke: 'accent' }),
  css.class({ stroke: 'graph-1' }),
  css.class({ stroke: 'graph-2' }),
  css.class({ stroke: 'graph-3' }),
  css.class({ stroke: 'graph-4' }),
  css.class({ stroke: 'graph-5' }),
  css.class({ stroke: 'graph-6' }),
]
const fills = [
  css.class({ fill: 'accent' }),
  css.class({ fill: 'graph-1' }),
  css.class({ fill: 'graph-2' }),
  css.class({ fill: 'graph-3' }),
  css.class({ fill: 'graph-4' }),
  css.class({ fill: 'graph-5' }),
  css.class({ fill: 'graph-6' }),
]
const strokeOf = (color: number) => strokes[color % strokes.length] ?? ''
const fillOf = (color: number) => fills[color % fills.length] ?? ''

/** The graph cell is as wide as its lanes: 16 px a lane, 11 px in a narrow pane; past eight lanes they squeeze. */
const laneWidths = [
  css.class({ width: '16px', paneNarrow: { width: '11px' } }),
  css.class({ width: '32px', paneNarrow: { width: '22px' } }),
  css.class({ width: '48px', paneNarrow: { width: '33px' } }),
  css.class({ width: '64px', paneNarrow: { width: '44px' } }),
  css.class({ width: '80px', paneNarrow: { width: '55px' } }),
  css.class({ width: '96px', paneNarrow: { width: '66px' } }),
  css.class({ width: '112px', paneNarrow: { width: '77px' } }),
  css.class({ width: '128px', paneNarrow: { width: '88px' } }),
]

const styles = {
  panel: css.class({ containerType: 'inline-size', display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', color: 'fg' }),
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingInline: 1.5, paddingBlock: 1 }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  toolbar: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }),
  picker: css.class({ flex: '1 1 160px', minWidth: 0, paneNarrow: { flexBasis: '100%' } }),
  chips: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.25,
    paddingInline: 1,
    paddingBlock: 0.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    overflowX: 'auto',
    '& > *': { flex: 'none' },
  }),
  chipsEnd: css.class({ marginLeft: 'auto', display: 'flex', gap: 0.25 }),
  field: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    height: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
    phone: { height: '44px', fontSize: 'base' },
  }),
  fieldRow: css.class({ display: 'flex', gap: 0.75, paddingInline: 1.5, paddingBlock: 0.75 }),
  confirm: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    flexWrap: 'wrap',
    marginInline: 1.5,
    marginBottom: 1,
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
    fontSize: 'sm',
  }),
  status: css.class({
    margin: 0,
    paddingInline: 1.5,
    paddingBottom: 0.75,
    color: 'fg-muted',
    fontSize: 'sm',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  hint: css.class({ margin: 0, paddingInline: 1.5, fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  list: css.class({ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', margin: 0, padding: 0, listStyle: 'none' }),
  item: css.class({ display: 'flex', flexDirection: 'column' }),
  row: css.class({
    display: 'flex',
    alignItems: 'stretch',
    gap: 1,
    width: '100%',
    minHeight: '28px',
    paddingInline: 1,
    paddingBlock: 0,
    border: 0,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    '&[data-empty="true"]': { backgroundColor: 'bg-sidebar' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', borderLeftColor: 'accent' },
    phone: { minHeight: '44px' },
    touch: { minHeight: '44px' },
  }),
  graph: css.class({ position: 'relative', flex: 'none', alignSelf: 'stretch' }),
  layer: css.class({ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }),
  body: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, flex: '1 1 auto', minWidth: 0, paddingBlock: 0.5 }),
  badges: css.class({ display: 'flex', gap: 0.5, flex: '0 1 auto', minWidth: 0, overflow: 'hidden' }),
  badge: css.class({
    flex: 'none',
    maxWidth: '180px',
    paddingInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'fg-subtle',
    borderRadius: 'xs',
    fontFamily: 'mono',
    fontSize: '2xs',
    lineHeight: 'tight',
    color: 'fg',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '&[data-remote]': { borderStyle: 'dashed', borderColor: 'border-strong', color: 'fg-muted' },
    '&[data-workspace]': { borderRadius: 'sm', borderColor: 'border-strong', fontFamily: 'sans', color: 'fg-muted' },
    paneNarrow: { maxWidth: '96px' },
  }),
  text: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  muted: css.class({ color: 'fg-subtle' }),
  age: css.class({ flex: 'none', marginLeft: 'auto', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  detail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-raised',
  }),
  description: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'sm', lineHeight: 'code', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  meta: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  files: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.25 }),
  file: css.class({ display: 'flex', gap: 1, fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere' }),
  fileStatus: css.class({
    flex: 'none',
    width: '1.5ch',
    color: 'fg-muted',
    '&[data-status="added"]': { color: 'success-ink' },
    '&[data-status="deleted"]': { color: 'danger-ink' },
  }),
  stub: css.class({ strokeDasharray: '1 3', strokeOpacity: 0.6 }),
  conflict: css.class({ stroke: 'danger', fill: 'bg' }),
  hollow: css.class({ fill: 'bg' }),
}

/** A file's status as the one letter jj and git print. */
const statusLetter = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C' } satisfies Record<VcsFileChange['status'], string>

/** How long ago, in DSH's short form: `now`, `4m`, `2h`, `1d`, `3mo`, `2y`. */
export const relativeAge = (now: number, timestamp: number): string => {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  return months < 12 ? `${months}mo` : `${Math.floor(days / 365)}y`
}

/** The text search a person typed, over what a row shows and its ids. */
const matches = (revision: VcsRevision, query: string): boolean => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return [revision.description, revision.changeId, revision.commitId, revision.author, ...revision.bookmarks.map(ref => ref.name), ...revision.workspaces]
    .join('\n')
    .toLowerCase()
    .includes(needle)
}

const VcsHistoryModel = Schema.Struct({
  /** The repository the picker named; null reads the panel's thread workspace, else the installation's root. */
  root: Schema.NullOr(Schema.String),
  log: Schema.NullOr(Log),
  /** When the log was read: every row's age is measured from it, so a redraw never changes one. */
  now: Schema.Number,
  roots: Schema.Array(RootOption),
  loading: Schema.Boolean,
  problem: Schema.NullOr(Problem),
  selected: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Detail),
  detailProblem: Schema.NullOr(Problem),
  searching: Schema.Boolean,
  query: Schema.String,
  filtering: Schema.Boolean,
  revset: Schema.String,
  /** Push asked for its confirmation: nothing is sent until the person confirms. */
  confirmingPush: Schema.Boolean,
  writing: Schema.NullOr(Write),
  notice: Schema.String,
})
type VcsHistoryModel = typeof VcsHistoryModel.Type

const VcsHistoryDef = Html.component({ name: 'VcsHistory', model: VcsHistoryModel, message: VcsHistoryMessage, events: IslandEvents })

const rowRef = (changeId: string) => Html.ref(`VcsRow-${changeId}`, 'button')

/**
 * The three SVG elements the graph draws. `h` has HTML tags only, while the renderer creates these three in the SVG
 * namespace (`@effect/ui`'s `svgTags`), so the builders are made once here from the same `Html.Element` `h` uses.
 */
type Msg = typeof VcsHistoryMessage.Type
const svg = new Html.Element<Msg, never, Html.EventsOf<'svg'>, SVGSVGElement, 'svg'>('svg')
const path = new Html.Element<Msg, never, Html.EventsOf<'path'>, SVGPathElement, 'path'>('path')
const circle = new Html.Element<Msg, never, Html.EventsOf<'circle'>, SVGCircleElement, 'circle'>('circle')

/** A lane in the row's own coordinates: 10 units a lane, 20 units tall, the node in the middle; lanes turn at 15. */
const laneX = (lane: number) => lane * 10 + 5
const lanePath = (from: number, to: number, top: number, turn: number, bottom: number): string => {
  const fromX = laneX(from)
  const toX = laneX(to)
  if (fromX === toX) return `M ${fromX} ${top} V ${bottom}`
  const direction = toX > fromX ? 1 : -1
  const radius = Math.min(3, Math.abs(toX - fromX) / 2, turn - top, bottom - turn)
  return `M ${fromX} ${top} V ${turn - radius} Q ${fromX} ${turn} ${fromX + direction * radius} ${turn} H ${toX - direction * radius} Q ${toX} ${turn} ${toX} ${turn + radius} V ${bottom}`
}

/**
 * The row's lanes, stretched to its box (`preserveAspectRatio="none"`, strokes kept at 2 px), and its node drawn in a
 * second layer in percentages, so a circle stays round whatever height the row takes (28 px, 44 px on touch).
 */
const graphCell = VcsHistoryDef.fragment((h, revision: VcsRevision) => {
  const graph = revision.graph
  const lanes = Math.max(1, graph.laneCount)
  const nodeX = `${((graph.lane + 0.5) / lanes) * 100}%`
  const link = (key: string, link: VcsGraphLink, d: string) =>
    path
      .key(key)
      .attr('d', d)
      .attr('vector-effect', 'non-scaling-stroke')
      .class(link.terminal ? `${strokeOf(link.color)} ${styles.stub}` : strokeOf(link.color))
  const nodeColor = graph.color
  const node = () => {
    if (revision.conflict)
      return [
        circle.key('ring').attr('cx', nodeX).attr('cy', '50%').attr('r', '5').attr('stroke-width', '2').class(styles.conflict),
        svg
          .key('cross')
          .attr('x', nodeX)
          .attr('y', '50%')
          .attr('overflow', 'visible')
          .children(
            path.attr('d', 'M -2.5 -2.5 L 2.5 2.5 M 2.5 -2.5 L -2.5 2.5').attr('stroke-width', '1.75').attr('stroke-linecap', 'round').class(styles.conflict),
          ),
      ]
    if (revision.workingCopy)
      return [
        circle.key('halo').attr('cx', nodeX).attr('cy', '50%').attr('r', '7').attr('stroke-width', '1.5').attr('fill', 'none').class(strokeOf(nodeColor)),
        circle.key('dot').attr('cx', nodeX).attr('cy', '50%').attr('r', '4.5').class(fillOf(nodeColor)),
      ]
    if (revision.workspaces.length > 0) return [circle.key('dot').attr('cx', nodeX).attr('cy', '50%').attr('r', '5').class(fillOf(nodeColor))]
    return [
      circle
        .key('ring')
        .attr('cx', nodeX)
        .attr('cy', '50%')
        .attr('r', '4.5')
        .attr('stroke-width', '2')
        .attr('stroke-opacity', revision.immutable ? '0.6' : '1')
        .class(`${styles.hollow} ${strokeOf(nodeColor)}`),
    ]
  }
  return h.span
    .attr('data-graph-lanes', String(graph.laneCount))
    .attr('data-graph-lane', String(graph.lane))
    .class(`${styles.graph} ${laneWidths[Math.min(lanes, laneWidths.length) - 1] ?? ''}`)
    .children(
      svg
        .attr('aria-hidden', 'true')
        .attr('viewBox', `0 0 ${lanes * 10} 20`)
        .attr('preserveAspectRatio', 'none')
        .attr('fill', 'none')
        .attr('stroke-width', '2')
        .attr('stroke-linecap', 'round')
        .class(styles.layer)
        .children(
          ...graph.passing.map((pass, index) => link(`pass-${index}`, pass, lanePath(pass.from, pass.to, 0, 15, 20))),
          ...graph.incoming.map((incoming, index) => link(`in-${index}`, incoming, `M ${laneX(incoming.from)} 0 V 10`)),
          ...graph.outgoing.map((out, index) =>
            link(`out-${index}`, out, out.terminal ? `M ${laneX(graph.lane)} 10 V 17` : lanePath(graph.lane, out.to, 10, 15, 20)),
          ),
        ),
      svg
        .attr('aria-hidden', 'true')
        .class(styles.layer)
        .children(...node()),
    )
})

/** Workspace pills, then local bookmarks boxed, then remote ones dashed with their remote. */
const badges = VcsHistoryDef.fragment((h, revision: VcsRevision) =>
  h.span
    .class(styles.badges)
    .children(
      ...revision.workspaces.map(name =>
        h.span.key(`ws-${name}`).attr('data-workspace', name).attr('title', `Workspace ${name}`).class(styles.badge).children(name),
      ),
      ...revision.bookmarks.map(ref =>
        ref.remote === null
          ? h.span.key(`b-${ref.name}`).attr('data-bookmark', ref.name).class(styles.badge).children(ref.name)
          : h.span
              .key(`r-${ref.name}@${ref.remote}`)
              .attr('data-bookmark', `${ref.name}@${ref.remote}`)
              .attr('data-remote', ref.remote)
              .class(styles.badge)
              .children(`${ref.name}@${ref.remote}`),
      ),
      ...revision.tags.map(tag => h.span.key(`t-${tag}`).attr('data-tag', tag).class(styles.badge).children(tag)),
    ),
)

/** What the row says: the first line, or a muted "No description"; an empty revision adds a muted "No changes". */
const summary = VcsHistoryDef.fragment((h, revision: VcsRevision) =>
  h.span
    .attr('data-description', '')
    .class(styles.text)
    .children(
      revision.description === '' ? h.span.class(styles.muted).children(revision.empty ? 'wip' : 'No description') : revision.description,
      revision.empty ? h.span.class(styles.muted).children(' · No changes') : [],
    ),
)

const detailView = VcsHistoryDef.fragment((h, model: VcsHistoryModel, revision: VcsRevision) => {
  const detail = model.detail?.changeId === revision.changeId ? model.detail : null
  const problem = model.detailProblem
  return h.div
    .attr('data-vcs-detail', revision.changeId)
    .attr('aria-busy', String(detail === null && problem === null))
    .class(styles.detail)
    .children(
      h.p.class(styles.meta).children(`${revision.shortId} · ${revision.commitId.slice(0, 12)} · ${revision.author === '' ? 'no author' : revision.author}`),
      problem === null ? [] : h.p.attr('role', 'alert').class(inlineError).children(problem.message),
      detail === null
        ? h.p.class(settingsNote).children(problem === null ? 'Reading the revision…' : problem.hint)
        : [
            h.pre
              .attr('data-vcs-description', '')
              .class(styles.description)
              .children(detail.description === '' ? 'No description' : detail.description),
            detail.files.length === 0
              ? h.p.attr('data-vcs-files', '0').class(settingsNote).children('No files changed')
              : h.ul
                  .attr('data-vcs-files', String(detail.files.length))
                  .class(styles.files)
                  .children(
                    ...detail.files.map(file =>
                      h.li
                        .key(file.path)
                        .attr('data-vcs-file', file.path)
                        .class(styles.file)
                        .children(
                          h.span.attr('data-status', file.status).class(styles.fileStatus).children(statusLetter[file.status]),
                          h.span.children(file.path),
                        ),
                    ),
                  ),
          ],
    )
})

const rowView = VcsHistoryDef.fragment((h, model: VcsHistoryModel, revision: VcsRevision) => {
  const selected = model.selected === revision.changeId
  return h.li
    .key(revision.commitId)
    .attr('data-vcs-revision', revision.changeId)
    .class(styles.item)
    .children(
      h.button
        .ref(rowRef(revision.changeId))
        .attr('type', 'button')
        .attr('role', 'option')
        .attr('aria-selected', String(selected))
        .attr('data-empty', String(revision.empty))
        .attr('data-working-copy', String(revision.workingCopy))
        .attr('title', revision.description === '' ? revision.shortId : `${revision.shortId} ${revision.description}`)
        .class(styles.row)
        .on('click', () => VcsHistoryMessage.ClickedRow({ changeId: revision.changeId }))
        .children(
          graphCell(h, revision),
          h.span
            .class(styles.body)
            .children(
              badges(h, revision),
              summary(h, revision),
              h.span
                .attr('data-age', '')
                .attr('title', new Date(revision.timestamp).toISOString())
                .class(styles.age)
                .children(relativeAge(model.now, revision.timestamp)),
            ),
        ),
      selected ? detailView(h, model, revision) : [],
    )
})

const writeLabel = { fetch: 'Fetch', push: 'Push', undo: 'Undo' } satisfies Record<Write, string>

const toolbar = VcsHistoryDef.fragment((h, model: VcsHistoryModel) => {
  const log = model.log
  const root = log?.root ?? ''
  const options = [
    ...(root === '' ? [] : [{ value: root, label: root.split('/').at(-1) ?? root }]),
    ...model.roots.filter(option => option.root !== root).map(option => ({ value: option.root, label: option.label })),
  ]
  const busy = model.writing !== null || log === null
  const writeButton = (write: Write, disabledReason: string) =>
    Button(h, { props: { type: 'button', disabled: busy || disabledReason !== '' }, onPress: VcsHistoryMessage.ClickedWrite({ write }) })
      .attr('data-vcs-action', write)
      .attr('title', disabledReason === '' ? writeLabel[write] : disabledReason)
      .attr('aria-busy', String(model.writing === write))
      .class(buttonClasses.secondarySm)
      .children(writeLabel[write])
  return h.div.class(styles.toolbar).children(
    h.span.class(styles.picker).children(
      SelectField(h, {
        key: 'root',
        props: {
          id: 'vcs-history-root',
          label: 'Repository',
          value: root,
          wide: true,
          disabled: options.length < 2,
          placeholder: model.loading ? 'Reading…' : 'No repository',
          options,
        },
        onEmit: ({ value }) => VcsHistoryMessage.PickedRoot({ root: value }),
      }),
    ),
    writeButton('fetch', ''),
    writeButton('push', ''),
    writeButton('undo', log?.vcs === 'git' ? 'Git keeps no operation log to undo: use git reflog in a terminal' : ''),
    Button(h, { props: { type: 'button', disabled: model.loading }, onPress: VcsHistoryMessage.ClickedRefresh() })
      .attr('data-vcs-action', 'refresh')
      .attr('aria-label', 'Refresh')
      .attr('title', 'Refresh')
      .attr('aria-busy', String(model.loading))
      .class(buttonClasses.secondarySm)
      .children('Refresh'),
  )
})

const chipsRow = VcsHistoryDef.fragment((h, model: VcsHistoryModel) =>
  h.div
    .attr('role', 'toolbar')
    .attr('aria-label', 'Landmarks')
    .class(styles.chips)
    .children(
      ...(model.log?.landmarks ?? []).map(landmark => {
        const changeId = landmark.changeId
        return Button(h, {
          props: { type: 'button', disabled: changeId === null },
          onPress: VcsHistoryMessage.ClickedLandmark({ changeId: changeId ?? '' }),
        })
          .attr('data-vcs-landmark', landmark.id)
          .attr('title', changeId === null ? `${landmark.label} is not in this view` : `Select ${landmark.label}`)
          .class(buttonClasses.ghostSm)
          .children(landmark.label)
      }),
      Button(h, { props: { type: 'button', disabled: true }, onPress: VcsHistoryMessage.ClickedRefresh() })
        .attr('data-vcs-landmark', 'compare')
        .attr('title', 'Compare is not available yet')
        .class(buttonClasses.ghostSm)
        .children('Compare'),
      h.span.class(styles.chipsEnd).children(
        Button(h, { props: { type: 'button' }, onPress: VcsHistoryMessage.ToggledFilter() })
          .attr('data-vcs-action', 'filter')
          .attr('aria-pressed', String(model.filtering))
          .attr('title', 'Filter by revset')
          .class(buttonClasses.ghostSm)
          .children('Filter'),
        Button(h, { props: { type: 'button' }, onPress: VcsHistoryMessage.ToggledSearch() })
          .attr('data-vcs-action', 'search')
          .attr('aria-pressed', String(model.searching))
          .attr('title', 'Search descriptions, ids and bookmarks')
          .class(buttonClasses.ghostSm)
          .children('Search'),
      ),
    ),
)

const fields = VcsHistoryDef.fragment((h, model: VcsHistoryModel) => [
  model.filtering
    ? h.form
        .class(styles.fieldRow)
        .on('submit', () => VcsHistoryMessage.AppliedRevset())
        .children(
          h.input
            .attr('id', 'vcs-history-revset')
            .attr('type', 'text')
            .attr('aria-label', model.log?.vcs === 'git' ? 'Revisions' : 'Revset')
            .attr('placeholder', model.log?.revset ?? '')
            .class(styles.field)
            .value(model.revset)
            .on('input', ({ value }) => VcsHistoryMessage.TypedRevset({ revset: value })),
          Button(h, { props: { type: 'submit' } })
            .class(buttonClasses.secondarySm)
            .children('Apply'),
        )
    : null,
  model.searching
    ? h.div.class(styles.fieldRow).children(
        h.input
          .attr('id', 'vcs-history-search')
          .attr('type', 'search')
          .attr('aria-label', 'Search revisions')
          .attr('placeholder', 'Search descriptions, ids, bookmarks')
          .class(styles.field)
          .value(model.query)
          .on('input', ({ value }) => VcsHistoryMessage.TypedSearch({ query: value })),
      )
    : null,
])

const vcsTitle = { jj: 'Jujutsu', git: 'Git' } satisfies Record<typeof VcsKind.Type, string>

export const VcsHistoryNoDeps = VcsHistoryDef.make({
  init: $ =>
    $.set({
      root: null,
      log: null,
      now: 0,
      roots: [],
      loading: true,
      problem: null,
      selected: null,
      detail: null,
      detailProblem: null,
      searching: false,
      query: '',
      filtering: false,
      revset: '',
      confirmingPush: false,
      writing: null,
      notice: '',
    }).run(LoadLog.make({ root: null, revset: '' }), LoadRoots.make()),
  update: {
    Loaded: ($, { log, now }) => {
      const selected = log.revisions.some(revision => revision.changeId === $.model.selected) ? $.model.selected : null
      return $.evolve({ log, now, loading: false, problem: null, selected, detail: selected === null ? null : $.model.detail })
    },
    LoadFailed: ($, { problem }) => $.evolve({ loading: false, problem }),
    RootsLoaded: ($, { roots }) => $.evolve({ roots }),
    ClickedRefresh: $ => $.evolve({ loading: true }).run(LoadLog.make({ root: $.model.root, revset: $.model.revset })),
    PickedRoot: ($, { root }) =>
      $.evolve({ root, loading: true, selected: null, detail: null, notice: '' }).run(LoadLog.make({ root, revset: $.model.revset })),
    ClickedRow: ($, { changeId }) => {
      const root = $.model.log?.root
      if ($.model.selected === changeId || root === undefined) return $.evolve({ selected: null, detail: null, detailProblem: null })
      return $.evolve({ selected: changeId, detail: null, detailProblem: null }).run(ShowRevision.make({ root, changeId }))
    },
    ClickedLandmark: ($, { changeId }) => {
      const root = $.model.log?.root
      if (root === undefined || changeId === '') return $.evolve({})
      return $.evolve({ selected: changeId, detail: null, detailProblem: null, query: '' }).run(
        ShowRevision.make({ root, changeId }),
        HtmlCommand.scrollIntoView(rowRef(changeId), () => VcsHistoryMessage.Scrolled(), { block: 'nearest' }),
      )
    },
    Shown: ($, { detail }) => ($.model.selected === detail.changeId ? $.evolve({ detail, detailProblem: null }) : $.evolve({})),
    ShowFailed: ($, { changeId, problem }) => ($.model.selected === changeId ? $.evolve({ detailProblem: problem }) : $.evolve({})),
    Scrolled: $ => $.evolve({}),
    ClickedWrite: ($, { write }) => {
      const root = $.model.log?.root
      if (root === undefined || $.model.writing !== null) return $.evolve({})
      // Push reaches everyone with access to the remote: it asks once before anything leaves the machine.
      if (write === 'push' && !$.model.confirmingPush) return $.evolve({ confirmingPush: true, notice: '' })
      return $.evolve({ writing: write, confirmingPush: false, notice: '', problem: null }).run(RunWrite.make({ write, root }))
    },
    CancelledPush: $ => $.evolve({ confirmingPush: false }),
    Wrote: ($, { write, output }) =>
      $.evolve({ writing: null, loading: true, notice: output === '' ? `${writeLabel[write]} done` : output }).run(
        LoadLog.make({ root: $.model.root, revset: $.model.revset }),
      ),
    WriteFailed: ($, { problem }) => $.evolve({ writing: null, problem }),
    ToggledSearch: $ => $.evolve({ searching: !$.model.searching, query: '' }),
    TypedSearch: ($, { query }) => $.evolve({ query }),
    ToggledFilter: $ => $.evolve({ filtering: !$.model.filtering }),
    TypedRevset: ($, { revset }) => $.evolve({ revset }),
    AppliedRevset: $ => $.evolve({ loading: true, selected: null, detail: null }).run(LoadLog.make({ root: $.model.root, revset: $.model.revset })),
  },
  view: (h, model) => {
    const log = model.log
    const problem = model.problem
    const revisions = (log?.revisions ?? []).filter(revision => matches(revision, model.query))
    return h.section
      .attr('id', 'vcs-history-panel')
      .attr('data-vcs', log?.vcs ?? '')
      .attr('data-vcs-root', log?.root ?? '')
      .attr('aria-busy', String(model.loading))
      .class(`${styles.panel} ${phoneTargets}`)
      .children(
        h.div.class(styles.head).children(
          h.h1
            .attr('data-vcs-title', '')
            .class(log === null ? srOnly : styles.title)
            .children(log === null ? 'Version control' : vcsTitle[log.vcs]),
          toolbar(h, model),
        ),
        model.confirmingPush
          ? h.div
              .attr('role', 'alertdialog')
              .attr('aria-label', 'Push to the remote')
              .attr('data-vcs-confirm', 'push')
              .class(styles.confirm)
              .children(
                h.span.children(
                  log?.vcs === 'git'
                    ? 'Push the current branch to its upstream? Everyone with access to the remote sees it.'
                    : 'Push the tracked bookmarks that moved? Everyone with access to the remote sees them.',
                ),
                Button(h, { props: { type: 'button' }, onPress: VcsHistoryMessage.ClickedWrite({ write: 'push' }) })
                  .attr('data-vcs-action', 'confirm-push')
                  .class(buttonClasses.primarySm)
                  .children('Push'),
                Button(h, { props: { type: 'button' }, onPress: VcsHistoryMessage.CancelledPush() })
                  .attr('data-vcs-action', 'cancel-push')
                  .class(buttonClasses.secondarySm)
                  .children('Cancel'),
              )
          : [],
        problem === null
          ? []
          : [
              h.p.attr('role', 'alert').attr('data-vcs-problem', '').class(`${inlineError} ${styles.status}`).children(problem.message),
              problem.hint === '' ? false : h.p.attr('data-vcs-hint', '').class(styles.hint).children(problem.hint),
            ],
        model.notice === '' ? [] : h.p.attr('role', 'status').attr('data-vcs-notice', '').class(styles.status).children(model.notice),
        chipsRow(h, model),
        fields(h, model),
        log === null
          ? h.p.class(styles.status).children(model.loading ? 'Reading the history…' : '')
          : h.ul
              .attr('role', 'listbox')
              .attr('aria-label', 'Revisions')
              .attr('data-vcs-rows', String(revisions.length))
              .class(styles.list)
              .children(
                ...revisions.map(revision => rowView(h, model, revision)),
                revisions.length === 0
                  ? h.li.class(styles.status).children(model.query === '' ? 'No revisions in this view' : 'No revision matches the search')
                  : [],
                log.truncated ? h.li.class(`${styles.status} ${truncate}`).children('Older revisions are not listed: narrow the view with Filter') : [],
              ),
      )
  },
})

export const VcsHistoryEvents = IslandEvents

/** The History panel on Effect UI: its Commands read and write through the page's own connection. */
export const VcsHistory = VcsHistoryNoDeps.pipe(Component.provide([LoadLog.layer, LoadRoots.layer, ShowRevision.layer, RunWrite.layer], { local: true }))

export default {
  component: VcsHistory,
  events: VcsHistoryEvents,
  // The thread as this plugin's URL parameter (`p.vcs-history.threadId`): a link opens on that thread's workspace.
  urlParams: PluginUrl.declare({ threadId: Schema.String }),
} satisfies IslandModule
