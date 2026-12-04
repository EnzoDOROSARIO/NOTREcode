import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import {
  type FeatureMap,
  type FeatureRow,
  FeatureStatus,
  Source,
  SourceDiff,
  watchtowerDiff,
  watchtowerFeaturemap,
  watchtowerScan,
  watchtowerSources,
} from '../contracts.ts'
import { Comparison } from '../render.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The Watchtower panel (`plans/work/plugin-ui.md` chunk JJ3): the projects watchtower watches with when each was last
 * scanned (`watchtower.sources`), the “they have, we don’t” gaps of the current feature map
 * (`watchtower.featuremap`), what changed since the last recorded report (`watchtower.diff`), and **Scan now**
 * (`watchtower.scan`, a person’s action). An Effect UI island: it reads through the page’s connection, so the same
 * kernel checks apply as every other call.
 *
 * No timer lives here: the `watchtower.weekly` run kind is the scheduler, so an idle page costs nothing. The panel never
 * offers `watchtower.report`, which writes files (`writeTo`); the report stays a CLI or agent action, and the panel reads
 * the diff it already recorded.
 */

/** One watched project as `watchtower.sources` returns it: its configuration and the last scan, if any. */
export const WatchSourceRow = Schema.Struct({
  source: Source,
  lastScanAt: Schema.NullOr(Schema.Int),
  lastHead: Schema.NullOr(Schema.String),
})
export type WatchSourceRow = typeof WatchSourceRow.Type

/** One feature at least one watched project has and maocode does not, with the projects that have it. */
export const GapRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  group: Schema.String,
  /** maocode’s own status: `no` or `partial`, never `yes` (that is what makes it a gap). */
  ours: FeatureStatus,
  projects: Schema.Array(Schema.String),
})
export type GapRow = typeof GapRow.Type

/** Features in “they have, we don’t” the panel lists before the report's tail takes over. */
const gapLimit = 8

/** Commits the panel names per project before it counts the rest. */
const commitLimit = 3

export const WatchtowerMessage = UiSchema.TaggedEnum({
  Loaded: {
    rows: Schema.Array(WatchSourceRow),
    gaps: Schema.Array(GapRow),
    sinceAt: Schema.NullOr(Schema.Int),
    sources: Schema.Array(SourceDiff),
    /** What a read that was refused said, so one denied call still leaves the other two sections drawn. */
    error: Schema.String,
  },
  ClickedScan: {},
  Scanned: { sources: Schema.Int },
  Failed: { message: Schema.String },
})

/**
 * `watchtower.sources`, `watchtower.featuremap` and `watchtower.diff` in one read: opening the panel is one refresh of
 * everything it draws. A refused one keeps the others, so a server that serves the sources but not the map still shows
 * the list.
 */
export class LoadOverview extends Command.Service<LoadOverview>()('watchtower-island/LoadOverview', {
  args: {},
  success: WatchtowerMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const settled = <A, E>(read: Effect.Effect<A, E>) => read.pipe(Effect.result)
      return () =>
        Effect.gen(function* () {
          const [sources, map, diff] = yield* Effect.all(
            [settled(client.invoke(watchtowerSources, {})), settled(client.invoke(watchtowerFeaturemap, {})), settled(client.invoke(watchtowerDiff, {}))],
            { concurrency: 'unbounded' },
          )
          const failures = [sources, map, diff].flatMap(value => (value._tag === 'Failure' ? [describeError(value.failure)] : []))
          return WatchtowerMessage.Loaded({
            rows: sources._tag === 'Success' ? [...sources.success] : [],
            gaps: map._tag === 'Success' ? gapsOf(map.success) : [],
            sinceAt: diff._tag === 'Success' ? diff.success.sinceAt : null,
            sources: diff._tag === 'Success' ? [...diff.success.sources] : [],
            error: failures.join(' · '),
          })
        })
    }),
  )
}

/** `watchtower.scan`: the person's scan, over every watched project at the plugin's configuration. */
export class ScanNow extends Command.Service<ScanNow>()('watchtower-island/ScanNow', {
  args: {},
  success: WatchtowerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(watchtowerScan, {}).pipe(
          Effect.match({
            onSuccess: scan => WatchtowerMessage.Scanned({ sources: scan.sources.length }),
            onFailure: error => WatchtowerMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The gaps of one feature map: the report's own selection, so the panel and `mao watchtower report` never disagree. */
const gapsOf = (map: FeatureMap): ReadonlyArray<GapRow> =>
  Comparison.theyHaveWeDont(map)
    .slice(0, gapLimit)
    .map((row: FeatureRow) => ({
      id: row.id,
      name: row.name,
      group: row.group,
      ours: row.ours.status,
      projects: map.projects.filter(project => row.cells[project.id]?.status === 'yes').map(project => project.name),
    }))

const styles = {
  heading: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg-muted' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  name: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  gap: css.class({ paddingBlock: 0.75, fontSize: 'sm', overflowWrap: 'anywhere' }),
  changes: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  change: css.class({ margin: 0, fontSize: 'sm', color: 'fg', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }),
}

/** `2026-11-29` in UTC: the same day in every reader's browser. */
const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

const WatchtowerModel = Schema.Struct({
  rows: Schema.Array(WatchSourceRow),
  gaps: Schema.Array(GapRow),
  /** When the report the diff is measured against was recorded; `null` when none is recorded yet. */
  sinceAt: Schema.NullOr(Schema.Int),
  changes: Schema.Array(SourceDiff),
  /** False until the first read answers: "no report yet" is a fact about the installation, not the initial state. */
  loaded: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type WatchtowerModel = typeof WatchtowerModel.Type

const WatchtowerDef = Html.component({ name: 'Watchtower', model: WatchtowerModel, message: WatchtowerMessage, events: IslandEvents })

/** What the last scan says of one project: when, and the commit it read. */
const scanFacts = (row: WatchSourceRow): string =>
  row.lastScanAt === null ? 'never scanned' : `scanned ${day(row.lastScanAt)}${row.lastHead === null ? '' : ` at ${row.lastHead.slice(0, 7)}`}`

/** The sources list: every watched project, oldest scan first in the order the configuration names them. */
const sourcesView = WatchtowerDef.fragment((h, model: WatchtowerModel) =>
  model.rows.length === 0
    ? h.p.attr('id', 'watchtower-sources-empty').class(settingsNote).children('No project is watched yet: add one in Settings › Watchtower, then Scan now.')
    : h.ul
        .attr('id', 'watchtower-sources')
        .class(styles.list)
        .children(
          ...model.rows.map(row =>
            h.li
              .key(row.source.id)
              .attr('data-source', row.source.id)
              .class(styles.row)
              .children(
                h.span.class(styles.name).children(row.source.name),
                h.span.attr('data-source-scan', row.source.id).class(styles.facts).children(scanFacts(row)),
              ),
          ),
        ),
)

/** The gaps: what a watched project has, what maocode has instead, and which projects lead. */
const gapsView = WatchtowerDef.fragment((h, model: WatchtowerModel) =>
  model.gaps.length === 0
    ? h.p.attr('id', 'watchtower-gaps-empty').class(settingsNote).children('Nothing: every feature a watched project has, maocode has too.')
    : h.ul
        .attr('id', 'watchtower-gaps')
        .class(styles.list)
        .children(
          ...model.gaps.map((gap, index) =>
            h.li
              .key(gap.id)
              .attr('data-gap', gap.id)
              .class(styles.gap)
              // Ranked like `mao watchtower report`: the most important gap a person could close first.
              .children(`${index + 1}. ${gap.name} (${gap.group}) — they: ${gap.projects.join(', ')}; maocode: ${gap.ours}`),
          ),
        ),
)

/** One project's changes since the last report: how many commits, their subjects, and the features detected anew. */
const changeText = (change: SourceDiff): string => {
  if (change.commits.length === 0 && change.featuresAdded.length === 0) return 'No new commits since the last report.'
  const subjects = change.commits.slice(0, commitLimit).map(commit => commit.subject)
  const rest = change.commits.length - subjects.length
  const parts = [
    change.commits.length === 0 ? 'No new commit(s)' : `${change.commits.length} new commit(s)${subjects.length === 0 ? '' : `: ${subjects.join(', ')}`}`,
    ...(rest > 0 ? [`+${rest} more`] : []),
    ...(change.featuresAdded.length === 0 ? [] : [`new: ${change.featuresAdded.join(', ')}`]),
  ]
  return parts.join(' · ')
}

/** The changes since the last report; before the first report everything scanned counts as new. */
const changesView = WatchtowerDef.fragment((h, model: WatchtowerModel) => {
  if (!model.loaded) return []
  if (model.sinceAt === null)
    return h.p
      .attr('id', 'watchtower-changes-empty')
      .class(settingsNote)
      .children('No report recorded yet: everything scanned so far counts as new. Run mao watchtower report in a terminal, or let the weekly run record one.')
  if (model.changes.length === 0) return h.p.attr('id', 'watchtower-changes-none').class(settingsNote).children('Nothing scanned since the last report.')
  return h.div
    .attr('id', 'watchtower-changes')
    .class(styles.changes)
    .children(
      h.p.class(settingsNote).children(`Since the report recorded on ${day(model.sinceAt)}:`),
      ...model.changes.map(change => h.p.key(change.sourceId).attr('data-change', change.sourceId).class(styles.change).children(changeText(change))),
    )
})

export const WatchtowerNoDeps = WatchtowerDef.make({
  // One read at mount: the panel has no timer, so an idle page costs nothing and the weekly run is the scheduler.
  init: $ => $.set({ rows: [], gaps: [], sinceAt: null, changes: [], loaded: false, notice: '', error: '', busy: false }).run(LoadOverview.make()),
  update: {
    Loaded: ($, { rows, gaps, sinceAt, sources, error }) => $.evolve({ rows, gaps, sinceAt, changes: sources, loaded: true, busy: false, error }),
    ClickedScan: $ => $.evolve({ busy: true, notice: '', error: '' }).run(ScanNow.make()),
    Scanned: ($, { sources }) =>
      $.evolve({ busy: false, error: '', notice: `Scanned ${TextKit.plural({ count: sources, one: 'source' })}.` }).run(LoadOverview.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'watchtower-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === ''
          ? h.p.attr('id', 'watchtower-error')
          : h.p.attr('id', 'watchtower-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === ''
          ? h.p.attr('id', 'watchtower-notice')
          : h.p.attr('id', 'watchtower-notice').attr('role', 'status').attr('data-watchtower-notice', '').class(settingsNote).children(model.notice),
        // The action sits with the heading it acts on, so it is above the list a person scrolls to read.
        h.div.class(styles.actions).children(
          h.h3.class(styles.heading).children('Sources'),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WatchtowerMessage.ClickedScan() })
            .attr('data-action', 'scan')
            .class(buttonClasses.primarySm)
            .children('Scan now'),
          h.span.class(settingsNote).children('Fetches each project read-only and records a snapshot. The weekly run does this on its own.'),
        ),
        sourcesView(h, model),
        h.h3.class(styles.heading).children('They have, we don’t'),
        gapsView(h, model),
        h.h3.class(styles.heading).children('Since the last report'),
        changesView(h, model),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const WatchtowerEvents = IslandEvents

/** The panel on Effect UI: its one read and its one write go through the page's connection. */
export const Watchtower = WatchtowerNoDeps.pipe(Component.provide([LoadOverview.layer, ScanNow.layer]))

export default { component: Watchtower, events: WatchtowerEvents } satisfies IslandModule
