import type { Html } from '@effect/ui/html'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { ProjectMark } from '@notrecode/threads/project-mark'
import { ProjectPicker } from '@notrecode/threads/project-picker'
import type { KnownProject } from '@notrecode/threads/projects'
import { TextKit } from '@notrecode/runtime-contracts/text'
import type { PartValue, PullRequestsPart, SummaryPart, UnknownPart } from '../contracts.ts'
import { needsYouFirst, type ProjectPartValues } from '../order.ts'
import { cappedCount, crossGlyph, diamondGlyph, dotGlyph, isFactUnknown, partLabels, reviewLine, tickGlyph } from './shared.ts'
import { styles } from './styles.ts'

/**
 * The Projects list (zen mockup 31): the title and its `+` (the existing Add project picker), the "Needs you first"
 * line, and one row per project sorted by what needs you: a review waiting, a stopped or waiting thread, a failing pull
 * request, a working thread, then the calm ones. Each part paints its own line as its answer arrives, and a project
 * whose parts have not answered says it is reading. A real Unknown part is one notice above the list per distinct
 * message and hint while its row says only the short fact; no repository and no remote are facts, never lines. Colour
 * never stands alone (the line says the state in words).
 */

interface ProjectsListModel {
  readonly projects: ReadonlyArray<KnownProject>
  readonly projectsLoaded: boolean
  readonly threads: Readonly<Record<string, PartValue>>
  readonly reviews: Readonly<Record<string, PartValue>>
  readonly pullRequests: Readonly<Record<string, PartValue>>
  readonly history: Readonly<Record<string, PartValue>>
  readonly problem: { readonly message: string; readonly hint: string } | null
  readonly now: number
}

type LineGlyph = 'diamond' | 'cross' | 'dot' | 'tick' | 'none'

const glyphOf = <M>(h: Html.H<M>, glyph: LineGlyph) => {
  if (glyph === 'diamond') return diamondGlyph(h)
  if (glyph === 'cross') return crossGlyph(h)
  if (glyph === 'dot') return dotGlyph(h)
  if (glyph === 'tick') return tickGlyph(h)
  return null
}

const statusLine = <M>(
  h: Html.H<M>,
  input: {
    readonly status: string
    readonly glyph: LineGlyph
    readonly text: string
    readonly warning?: boolean
    readonly part?: SummaryPart
  },
) =>
  h.div
    .class(input.warning === true ? classes(styles.line, styles.lineWarning) : styles.line)
    .attr('data-project-status', input.status)
    .attr('data-project-glyph', input.glyph)
    .attr('data-unknown-part', input.part)
    .children(glyphOf(h, input.glyph), h.span.class(styles.lineText).children(input.text))

const shortUnknownLine = <M>(h: Html.H<M>, part: SummaryPart) => statusLine(h, { status: 'unknown', glyph: 'none', text: `${partLabels[part]} unknown`, part })

const pullRequestLine = (pullRequests: PullRequestsPart): string => {
  if (pullRequests.open <= 0) return ''
  const count = cappedCount(pullRequests.open, pullRequests.capped)
  const noun = !pullRequests.capped && pullRequests.open === 1 ? 'pull request' : 'pull requests'
  return `${count} ${noun}`
}

const linesOf = <M>(
  h: Html.H<M>,
  input: {
    readonly threads: PartValue | undefined
    readonly reviews: PartValue | undefined
    readonly pullRequests: PartValue | undefined
    readonly history: PartValue | undefined
    readonly now: number
  },
) => {
  const lines: Array<ReturnType<typeof statusLine<M>>> = []
  const { threads, reviews, pullRequests, history } = input

  if (reviews !== undefined) {
    if (reviews._tag === 'Unknown') {
      if (!isFactUnknown(reviews)) lines.push(shortUnknownLine(h, 'reviews'))
    } else if (reviews._tag === 'Reviews') {
      const text = reviewLine(reviews)
      if (text !== '') lines.push(statusLine(h, { status: 'reviews', glyph: 'diamond', text, warning: true }))
    }
  }

  if (threads !== undefined) {
    if (threads._tag === 'Unknown') {
      if (!isFactUnknown(threads)) lines.push(shortUnknownLine(h, 'threads'))
    } else if (threads._tag === 'Threads') {
      if (threads.failed > 0)
        lines.push(
          statusLine(h, {
            status: 'threads-stopped',
            glyph: 'cross',
            text: `${threads.failed} ${threads.failed === 1 ? 'thread' : 'threads'} stopped`,
          }),
        )
      if (threads.waiting > 0)
        lines.push(
          statusLine(h, {
            status: 'threads-waiting',
            glyph: 'diamond',
            text: `${threads.waiting} ${threads.waiting === 1 ? 'thread' : 'threads'} waiting`,
          }),
        )
    }
  }

  if (pullRequests !== undefined && pullRequests._tag === 'Unknown' && !isFactUnknown(pullRequests)) lines.push(shortUnknownLine(h, 'pullRequests'))

  const knownPullRequests = pullRequests?._tag === 'PullRequests' ? pullRequests : undefined
  if (knownPullRequests !== undefined && knownPullRequests.failing > 0)
    lines.push(
      statusLine(h, {
        status: 'pullRequests-failing',
        glyph: 'cross',
        text: `${knownPullRequests.failing} ${knownPullRequests.failing === 1 ? 'pull request' : 'pull requests'} failing`,
      }),
    )

  const working = threads?._tag === 'Threads' ? threads.working : 0
  const prText = knownPullRequests === undefined ? '' : pullRequestLine(knownPullRequests)
  if (working > 0) {
    const pieces = [`${working} ${working === 1 ? 'thread' : 'threads'} working`]
    if (prText !== '') pieces.push(prText)
    lines.push(statusLine(h, { status: 'threads', glyph: 'dot', text: pieces.join(', ') }))
  } else if (prText !== '') {
    lines.push(statusLine(h, { status: 'threads', glyph: 'none', text: prText }))
  }

  if (history !== undefined && history._tag === 'Unknown' && !isFactUnknown(history)) lines.push(shortUnknownLine(h, 'history'))

  const pending = threads === undefined || reviews === undefined || pullRequests === undefined || history === undefined
  if (pending) lines.push(statusLine(h, { status: 'reading', glyph: 'none', text: 'Reading…' }))

  const neutralThreads =
    threads !== undefined &&
    ((threads._tag === 'Threads' && threads.working === 0 && threads.waiting === 0 && threads.failed === 0 && threads.items.length === 0) ||
      isFactUnknown(threads))
  const neutralReviews = reviews !== undefined && ((reviews._tag === 'Reviews' && reviews.waiting === 0 && reviews.newest === null) || isFactUnknown(reviews))
  const neutralPullRequests =
    pullRequests !== undefined &&
    ((pullRequests._tag === 'PullRequests' && pullRequests.open === 0 && pullRequests.failing === 0 && pullRequests.newest.length === 0) ||
      isFactUnknown(pullRequests))
  const neutralHistory = history !== undefined && (history._tag === 'History' || isFactUnknown(history))
  if (neutralThreads && neutralReviews && neutralPullRequests && neutralHistory) {
    const last = history?._tag === 'History' ? history.last : null
    const text = last === null ? 'Nothing waits' : `Nothing waits, last change ${TextKit.age({ now: input.now, at: last.at, style: 'detail' })}`
    lines.push(statusLine(h, { status: 'calm', glyph: 'tick', text }))
  }

  return lines
}

const noticesOf = (model: ProjectsListModel): ReadonlyArray<UnknownPart> => {
  const notices = new Map<string, UnknownPart>()
  for (const values of [model.threads, model.reviews, model.pullRequests, model.history]) {
    for (const value of Object.values(values)) {
      if (value._tag !== 'Unknown' || isFactUnknown(value)) continue
      const key = `${value.message}\u0000${value.hint}`
      if (!notices.has(key)) notices.set(key, value)
    }
  }
  return [...notices.values()]
}

export interface ProjectsListViewInput<M> {
  readonly model: ProjectsListModel
  readonly onOpen: (project: string) => M
  readonly onAdded: (path: string) => M | undefined
  readonly onOpenPicker: () => M
}

/** The list's whole view, drawn inside the panel's own frame. */
export const projectsListView = <M>(h: Html.H<M>, input: ProjectsListViewInput<M>) => {
  const { model } = input
  const partMap = new Map<string, ProjectPartValues>(
    model.projects.map(project => [
      project.path,
      {
        threads: model.threads[project.path],
        reviews: model.reviews[project.path],
        pullRequests: model.pullRequests[project.path],
      },
    ]),
  )
  const ordered = needsYouFirst(model.projects, partMap)
  const notices = noticesOf(model)

  const body =
    model.projects.length === 0
      ? model.problem !== null
        ? h.div
            .class(styles.unknown)
            .attr('data-projects-problem', '')
            .children(h.span.class(styles.unknownMessage).children(model.problem.message), ' ', h.span.class(styles.unknownHint).children(model.problem.hint))
        : !model.projectsLoaded
          ? h.div.class(styles.empty).attr('data-projects-reading', 'projects').children(h.p.class(styles.emptyText).children('Reading projects…'))
          : h.div
              .class(styles.empty)
              .attr('data-empty', 'projects')
              .children(
                h.p.class(styles.emptyTitle).children('No projects yet'),
                h.p.class(styles.emptyText).children('Add a project folder to start a thread in it.'),
                h.button
                  .attr('type', 'button')
                  .attr('data-projects-add', '')
                  .attr('data-projects-panel-add', '')
                  .class(styles.newThreadButton)
                  .on('click', input.onOpenPicker())
                  .children(h.span.class(iconMasks.plus).attr('aria-hidden', 'true'), 'Add project'),
              )
      : h.div
          .class(styles.list)
          .attr('role', 'list')
          .attr('data-projects-rows', '')
          .children(
            ...ordered.map(project =>
              h.div
                .key(project.path)
                .class(styles.listItem)
                .attr('role', 'listitem')
                .attr('data-project-row-item', '')
                .children(
                  h.button
                    .attr('type', 'button')
                    .attr('data-project-row', project.path)
                    .class(styles.row)
                    .on('click', input.onOpen(project.path))
                    .children(
                      h.span.class(styles.rowMark).children(ProjectMark.draw(h, { name: project.name, icon: project.image, size: 'large' })),
                      h.div.class(styles.rowBody).children(
                        h.div.class(styles.rowTitle).children(project.name),
                        ...linesOf(h, {
                          threads: model.threads[project.path],
                          reviews: model.reviews[project.path],
                          pullRequests: model.pullRequests[project.path],
                          history: model.history[project.path],
                          now: model.now,
                        }),
                      ),
                      h.span.class(styles.rowChevron).attr('aria-hidden', 'true').children(h.span.class(iconMasks.chevron)),
                    ),
                ),
            ),
          )

  return h.div
    .class(styles.column)
    .attr('data-projects-list', '')
    .children(
      h.header.class(styles.header).children(
        h.h1.class(styles.title).children('Projects'),
        ProjectPicker(h, {
          key: 'projects-add',
          props: {
            id: 'projects-add',
            mode: 'add',
            project: '',
            threadId: '',
            addLabel: 'Add project',
            railTrigger: styles.plusButton,
            side: 'bottom',
          },
          onEmit: event => (event._tag === 'Added' ? input.onAdded(event.path) : undefined),
        }),
      ),
      h.div
        .class(styles.legend)
        .attr('data-projects-order', 'needs-you-first')
        .children(h.span.class(styles.legendIcon).children(h.span.class(iconMasks.sliders).attr('aria-hidden', 'true')), 'Needs you first'),
      ...(model.problem !== null && model.projects.length > 0
        ? [
            h.div
              .class(styles.unknown)
              .attr('data-projects-problem', '')
              .children(
                h.span.class(styles.unknownMessage).children(model.problem.message),
                ' ',
                h.span.class(styles.unknownHint).children(model.problem.hint),
              ),
          ]
        : []),
      ...(notices.length === 0
        ? []
        : [
            h.div
              .class(styles.notices)
              .children(
                ...notices.map((value, index) =>
                  h.div
                    .key(String(index))
                    .class(styles.unknown)
                    .attr('data-projects-notice', '')
                    .children(h.span.class(styles.unknownMessage).children(value.message), ' ', h.span.class(styles.unknownHint).children(value.hint)),
                ),
              ),
          ]),
      body,
    )
}
