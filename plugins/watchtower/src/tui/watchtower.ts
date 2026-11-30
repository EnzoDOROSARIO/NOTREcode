import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Result, Schema } from 'effect'
import { type FeatureMap, FeatureMap as FeatureMapSchema, ScanResult, WatchDiff } from '../contracts.ts'
import { Comparison } from '../render.ts'

/**
 * The Watchtower screen (VISION 3.29, the TUI half): the projects watchtower watches with when each was last scanned, the
 * gaps of the current feature map, and what changed since the last recorded report. `/watchtower` opens it, Enter shows
 * the changes (`watchtower.diff`) and `s` scans every project after a second press, because a scan fetches each checkout.
 *
 * The rows come from `watchtower.featuremap`, whose `projects` are the watched sources with their last scan: the same
 * project list `watchtower.sources` answers, plus the “they have, we don’t” rows in one read. The diff beside it adds the
 * commits since the last report, so a row says both when it was last read and how much moved since the report.
 */

/**
 * A source nobody scanned in this many days is stale, and the weekly run is due: the same default as
 * `WatchtowerOptions.intervalDays`, which only the plugin can read. The row says the age either way, so a configured
 * interval that differs makes the word wrong, never the fact.
 */
const staleDays = 7

const dayMillis = 24 * 60 * 60 * 1000

/** Gaps listed before the rest are counted in one last row; the report keeps the full list. */
const gapLimit = 8

/** `2026-11-20` in UTC: one day for every reader, as the web panel and the report print it. */
const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** `9d ago`: an age a person reads at a glance, because a scan date alone hides how long ago it was. */
const ago = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

/** The commits a source has since the last report, in the words the row has room for. */
const sinceReport = (commits: number, sinceAt: number | null): string => {
  const count = `${commits} new commit${commits === 1 ? '' : 's'}`
  return sinceAt === null ? `${count}, no report yet` : `${count} since ${day(sinceAt)}`
}

/**
 * What a row says where its count would be, when nothing answered: a count nobody read is unknown, never `0`. The same
 * words head the one line that says what makes a real one appear.
 */
const changesUnavailable = 'changes unavailable'

/**
 * What Enter answers while the count is unknown: the diff is measured against scans and a report, so a map with no
 * source to compare has no changes to show, and “nothing moved” would claim a comparison nobody ran. The one press that
 * makes a diff measurable is `s`, and the `return` after it reads what it found.
 */
const changesNeedScan = `${changesUnavailable}: press s to scan, then ⏎ reads what moved`

/**
 * Whether the diff has anything to compare. It measures the newest scan against the last recorded report, so a map nobody
 * scanned yet has no count to add to any row: the screen skips that read rather than print the zero a reader would take
 * for “nothing moved”. Decoded rather than trusted, because a predicate that threw would take the screen down with it.
 */
const scanned = (primary: Schema.Json): boolean => {
  const decoded = Schema.decodeUnknownResult(FeatureMapSchema)(primary)
  return Result.isSuccess(decoded) && decoded.success.projects.some(project => project.scannedAt !== null)
}

/**
 * A feature name as a row's label: catalog names run long, and a label that takes the list's whole width leaves its
 * own facts unreadable. The row keeps the first words and the report prints the name in full.
 */
const shortName = (text: string, max = 32): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The projects leading on one gap, counted rather than named: a row has room for the count, the report for the names. */
const leaders = (map: FeatureMap, cells: FeatureMap['rows'][number]['cells']): ReadonlyArray<string> =>
  map.projects.filter(project => cells[project.id]?.status === 'yes').map(project => project.name)

/**
 * One row per watched project (its age, whether it is stale, and the commits the diff found since the last report), then
 * the “they have, we don’t” rows the report itself ranks. A project nobody scanned says so, and its count says the count
 * is unavailable: an unknown age or an unread count is a fact, never a fresh-looking zero. The gap rows need no scan, so
 * they are here either way.
 */
const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => {
  const map: FeatureMap = ScreenSpecs.decode(FeatureMapSchema, output)
  const diff = also === undefined ? null : ScreenSpecs.decode(WatchDiff, also)
  const now = Date.now()
  const watched = map.projects.map((project): ScreenRow => {
    const commits = diff?.sources.find(source => source.sourceId === project.id)?.commits.length
    const stale = project.scannedAt === null || now - project.scannedAt > staleDays * dayMillis
    // A project nobody scanned has no count, and a diff the screen did not read has no report date: the row names the fact
    // it is missing instead of the zero that reads as “nothing moved”. A zero the diff did read stays a zero.
    const changes = project.scannedAt === null || diff === null ? changesUnavailable : sinceReport(commits ?? 0, diff.sinceAt)
    return {
      key: project.id,
      label: project.name,
      detail: [project.scannedAt === null ? 'never scanned' : `scanned ${ago(project.scannedAt, now)}`, ...(stale ? ['stale'] : []), changes].join(' · '),
      section: 'watched projects',
      data: { source: project.id },
    }
  })
  const uncounted = diff === null || map.projects.some(project => project.scannedAt === null)
  const recovery: ReadonlyArray<ScreenRow> = uncounted
    ? [
        {
          key: 'watchtower:changes-unavailable',
          label: changesUnavailable,
          detail: 'press s to scan: a count needs a scan to measure, and a report to measure it from',
          section: 'watched projects',
          data: { source: null },
        },
      ]
    : []
  const missing = Comparison.theyHaveWeDont(map)
  const gaps = missing.slice(0, gapLimit).map((row, index): ScreenRow => {
    const have = leaders(map, row.cells)
    return {
      key: `gap:${row.id}`,
      label: `${index + 1}. ${shortName(row.name)}`,
      detail: `${row.group} · ${have.length === 1 ? '1 project has' : `${have.length} projects have`} it · maocode: ${row.ours.status}`,
      section: 'they have, we don’t',
      data: { source: null },
    }
  })
  const counted: ReadonlyArray<ScreenRow> =
    missing.length > gaps.length
      ? [
          {
            key: 'gap:more',
            label: `+${missing.length - gaps.length} more gap(s)`,
            detail: 'the report lists every one: mao watchtower report',
            section: 'they have, we don’t',
            data: { source: null },
          },
        ]
      : []
  return [...watched, ...recovery, ...gaps, ...counted]
}

/** One source’s changes: the heads it moved between, then every commit and every feature detected anew. */
const sourceLines = (source: Schema.Schema.Type<typeof WatchDiff>['sources'][number]): ReadonlyArray<string> => [
  `${source.sourceId}: ${source.commits.length} new commit(s)${source.fromHead === null ? '' : ` from ${source.fromHead.slice(0, 7)}`}${source.toHead === null ? '' : ` to ${source.toHead.slice(0, 7)}`}`,
  ...source.commits.map(commit => `  ${commit.hash.slice(0, 7)} ${commit.subject}`),
  ...(source.featuresAdded.length === 0 ? [] : [`  new: ${source.featuresAdded.join(', ')}`]),
]

/**
 * What Enter shows: the commits and detected features per project since the last recorded report, and the feature-map
 * statuses that moved. Before the first report everything scanned counts as new, which the first line says. A diff with
 * no source measured nothing, so it answers with what makes one instead of the zero it would invent.
 */
const diffText = (output: Schema.Json): string => {
  const diff = ScreenSpecs.decode(WatchDiff, output)
  if (diff.sources.length === 0) return changesNeedScan
  const header = diff.sinceAt === null ? 'no report recorded yet: everything scanned so far counts as new' : `since the report recorded on ${day(diff.sinceAt)}`
  const changed = diff.sources.filter(source => source.commits.length > 0 || source.featuresAdded.length > 0)
  const statuses = diff.statusChanges.map(change => `${change.featureId} / ${change.projectId}: ${change.before} → ${change.after}`)
  return [
    header,
    ...(changed.length === 0 ? ['nothing moved in the watched projects.'] : changed.flatMap(source => ['', ...sourceLines(source)])),
    ...(statuses.length === 0 ? [] : ['', 'feature-map statuses that moved:', ...statuses.map(status => `  ${status}`)]),
  ].join('\n')
}

/** What `s` answers: every project the scan read, and each warning it recorded instead of stopping. */
const scanText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(ScanResult, output)
  const warned = result.sources.filter(source => source.warnings.length > 0)
  return [
    `scanned ${result.sources.length} source(s) · ${warned.length} with a warning`,
    ...result.sources.flatMap(source => [
      `  ${source.sourceId}: ${source.commits.length} new commit(s)${source.warnings.length === 0 ? '' : ` · ${source.warnings.length} warning(s)`}`,
    ]),
    ...warned.flatMap(source => source.warnings.map(warning => `  ! ${source.sourceId}: ${warning}`)),
  ].join('\n')
}

/**
 * One screen: the watch list with its ages and the gaps under it, Enter for the changes and `s` for a scan. Every key
 * runs an operation the kernel exposes, so the same screen works on a remote connection that offers them; `s` asks
 * first because a scan fetches each watched project from the network.
 */
const watchtowerScreen: ScreenSpec = {
  id: 'watchtower',
  title: 'Watchtower',
  slash: 'watchtower',
  load: { operation: 'watchtower.featuremap', input: () => ({}) },
  also: { operation: 'watchtower.diff', input: () => ({}), when: scanned },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Changes since the report',
      operation: 'watchtower.diff',
      // A row that says the count is unavailable has nothing to open: the press refuses with the way to get one, rather
      // than printing the zero that row exists to avoid.
      input: row => {
        if (row.key === 'watchtower:changes-unavailable') throw new Error(changesNeedScan)
        return {}
      },
      confirm: false,
      after: 'result',
      format: diffText,
    },
    {
      key: 's',
      label: 'Scan now (fetches every project)',
      operation: 'watchtower.scan',
      input: () => ({}),
      confirm: true,
      after: 'result',
      format: scanText,
    },
  ],
}

export default watchtowerScreen
