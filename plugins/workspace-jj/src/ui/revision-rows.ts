import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import type { VcsGraphLink, VcsRevision } from '../vcs-contracts.ts'

/**
 * One revision row's drawing, shared by the History panel (`vcs-history.ts`) and the revision chip's graph
 * (`revision-chip.ts`): its lane graph, its workspace and bookmark badges and its first description line. Each takes the
 * caller's `h`, so both components draw the same lanes from the same `vcs.log` answer.
 */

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
  graph: css.class({ position: 'relative', flex: 'none', alignSelf: 'stretch' }),
  layer: css.class({ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }),
  grab: css.class({ cursor: 'grab' }),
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
  stub: css.class({ strokeDasharray: '1 3', strokeOpacity: 0.6 }),
  conflict: css.class({ stroke: 'danger', fill: 'bg' }),
  hollow: css.class({ fill: 'bg' }),
}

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
 * second layer in percentages, so a circle stays round whatever height the row takes (28 px, 44 px on touch). `h` has
 * HTML tags only, while the renderer creates these three in the SVG namespace (`@effect/ui`'s `svgTags`), so the
 * builders are made here from the same `Html.Element` `h` uses.
 */
const graphCell = <M>(h: Html.H<M>, revision: VcsRevision) => {
  const svg = new Html.Element<M, never, Html.EventsOf<'svg'>, SVGSVGElement, 'svg'>('svg')
  const path = new Html.Element<M, never, Html.EventsOf<'path'>, SVGPathElement, 'path'>('path')
  const circle = new Html.Element<M, never, Html.EventsOf<'circle'>, SVGCircleElement, 'circle'>('circle')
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
}

/** The drag types the Version control panel's rows carry and take: a local bookmark, a tag, a revision. */
export const dragTypes = {
  bookmark: 'application/x-maocode-vcs-bookmark',
  tag: 'application/x-maocode-vcs-tag',
  revision: 'application/x-maocode-vcs-revision',
} as const

/**
 * Workspace pills, then local bookmarks boxed, then remote ones dashed with their remote. With `draggable`, a local
 * bookmark and a tag drag as themselves onto another row (the panel moves them there).
 */
const badges = <M>(h: Html.H<M>, revision: VcsRevision, options: { readonly draggable?: boolean } = {}) =>
  h.span.class(styles.badges).children(
    ...revision.workspaces.map(name =>
      h.span.key(`ws-${name}`).attr('data-workspace', name).attr('title', `Workspace ${name}`).class(styles.badge).children(name),
    ),
    ...revision.bookmarks.map(ref =>
      ref.remote === null
        ? options.draggable === true
          ? h.span
              .key(`b-${ref.name}`)
              .attr('data-bookmark', ref.name)
              .attr('data-tip', `Drag ${ref.name} onto a revision to move it there`)
              .class(styles.badge, styles.grab)
              .draggable({ [dragTypes.bookmark]: ref.name }, { effectAllowed: 'move' })
              .children(ref.name)
          : h.span.key(`b-${ref.name}`).attr('data-bookmark', ref.name).class(styles.badge).children(ref.name)
        : h.span
            .key(`r-${ref.name}@${ref.remote}`)
            .attr('data-bookmark', `${ref.name}@${ref.remote}`)
            .attr('data-remote', ref.remote)
            .class(styles.badge)
            .children(`${ref.name}@${ref.remote}`),
    ),
    ...revision.tags.map(tag =>
      options.draggable === true
        ? h.span
            .key(`t-${tag}`)
            .attr('data-tag', tag)
            .attr('data-tip', `Drag ${tag} onto a revision to move it there`)
            .class(styles.badge, styles.grab)
            .draggable({ [dragTypes.tag]: tag }, { effectAllowed: 'move' })
            .children(tag)
        : h.span.key(`t-${tag}`).attr('data-tag', tag).class(styles.badge).children(tag),
    ),
  )

/** What the row says: the first line, or a muted "No description"; an empty revision adds a muted "No changes". */
const summary = <M>(h: Html.H<M>, revision: VcsRevision) =>
  h.span
    .attr('data-description', '')
    .class(styles.text)
    .children(
      revision.description === '' ? h.span.class(styles.muted).children(revision.empty ? 'wip' : 'No description') : revision.description,
      revision.empty ? h.span.class(styles.muted).children(' · No changes') : [],
    )

/** One revision row's three parts, each taking the caller's `h`. */
export class RevisionRow {
  static readonly graph = graphCell
  static readonly badges = badges
  static readonly summary = summary
}
