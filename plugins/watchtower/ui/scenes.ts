import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { SourceDiff, StatusChange } from '../src/contracts.ts'

/**
 * The TUI Watchtower screen's scenes (`plugins/watchtower/src/tui/watchtower.ts`, VISION 3.29, plans/sandbox.md chunk A):
 * the watch list before any project was scanned (no age, no gap yet), the read still in flight, a read that failed, and a
 * watch list with one project scanned, one never, a commit that moved and the two gaps that followed it.
 *
 * A moment in a capture never moves: `ago` reads `scannedAt` against the wall clock and clamps a stamp in the future to
 * `0m ago`, and `day` prints a fixed instant as its own date, so both rows read the same on every run.
 */

/** Far enough ahead that every age clamps to `0m ago` for as long as this capture is read. */
const justNow = 4_000_000_000_000

/** The report this diff is compared against, 2026-11-24T00:00:00Z, fixed so the row that names it never changes. */
const reported = 1_795_478_400_000

const cell = (status: 'yes' | 'no' | 'unknown') => ({ status, origin: 'curated' as const, evidence: [], review: null })

/** One watched project: its own cohort, the head it was read at, and when. */
const project = (input: { readonly id: string; readonly name: string; readonly head: string | null; readonly scannedAt: number | null }) => ({
  id: input.id,
  name: input.name,
  cohort: 'Harnesses',
  head: input.head,
  scannedAt: input.scannedAt,
})

const projects = [
  project({ id: 'opencode', name: 'opencode', head: 'b135b59e2960', scannedAt: justNow }),
  project({ id: 't3code', name: 't3code', head: null, scannedAt: null }),
]

/** A gap is a feature a watched project has and maocode does not: the row needs one project cell at `yes`. */
const gap = (input: { readonly id: string; readonly group: string; readonly name: string; readonly priority: number }) => ({
  id: input.id,
  group: input.group,
  name: input.name,
  priority: input.priority,
  ours: cell('no'),
  cells: { opencode: cell('yes'), t3code: cell('no') },
})

const rows = [
  gap({ id: 'f-remote-attach', group: 'UI/CLI', name: 'attach a terminal to a running server', priority: 1 }),
  gap({ id: 'f-undo-window', group: 'agent loop', name: 'a configurable undo window before a write applies', priority: 2 }),
]

const featureMap = (input: { readonly projects: ReadonlyArray<ReturnType<typeof project>>; readonly rows: ReadonlyArray<ReturnType<typeof gap>> }) => ({
  at: reported,
  // No scan has been recorded yet in the empty scene, which is what the rows say: an unknown age, never a fresh zero.
  scanId: null,
  curatedAt: '2026-11-24',
  projects: [...input.projects],
  rows: [...input.rows],
})

const diff = (input: { readonly sources: ReadonlyArray<SourceDiff>; readonly statusChanges: ReadonlyArray<StatusChange> }) => ({
  sinceReportId: 'rep-1',
  sinceAt: reported,
  sources: [...input.sources],
  statusChanges: [...input.statusChanges],
})

const commit = {
  hash: 'b135b59e2960aa',
  at: '2026-11-30T03:15:00.000Z',
  author: 'Emi',
  subject: 'feat(tui): draw every screen from its plugin’s scenes',
}

/** The terminal pairs itself on connect, so every scene answers that lease too, with a fixed id. */
const lease = {
  ok: true as const,
  output: {
    _tag: 'Opened' as const,
    pairing: '33333333-4444-5555-6666-777777777777',
    expiresAt: reported + 300_000,
    participant: 'owner',
  },
}

const nothing = diff({ sources: [], statusChanges: [] })

export default defineScenes({
  plugin: 'watchtower',
  scenes: [
    {
      id: 'watchtower-empty',
      label: 'Nothing scanned yet: the watch list names two projects and their unknown age',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [
        {
          operation: 'watchtower.featuremap',
          reply: {
            ok: true,
            output: featureMap({
              projects: [
                project({ id: 'opencode', name: 'opencode', head: null, scannedAt: null }),
                project({ id: 't3code', name: 't3code', head: null, scannedAt: null }),
              ],
              rows: [],
            }),
          },
        },
        { operation: 'watchtower.diff', reply: { ok: true, output: { ...nothing, sinceReportId: null, sinceAt: null } } },
        { operation: 'tui.pair', reply: lease },
      ],
    },
    {
      id: 'watchtower-loading',
      label: 'Reading the watch list',
      state: 'loading',
      viewport: 'desktop',
      fixtures: [{ operation: 'tui.pair', reply: lease }],
    },
    {
      id: 'watchtower-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        {
          operation: 'watchtower.featuremap',
          reply: { ok: false, error: 'WatchtowerFailure: the catalog is unreadable — run `mao watchtower scan` to rebuild it' },
        },
        { operation: 'tui.pair', reply: lease },
      ],
    },
    {
      id: 'watchtower-populated',
      label: 'One project scanned, one never, one commit since the report and the two gaps it left',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [
        { operation: 'watchtower.featuremap', reply: { ok: true, output: featureMap({ projects, rows }) } },
        {
          operation: 'watchtower.diff',
          reply: {
            ok: true,
            output: diff({
              sources: [
                {
                  sourceId: 'opencode',
                  fromHead: 'aaaaaaa1111',
                  toHead: 'b135b59e2960',
                  commits: [commit],
                  featuresAdded: ['attach a terminal to a running server'],
                  featuresRemoved: [],
                },
              ],
              statusChanges: [{ featureId: 'f-remote-attach', projectId: 'opencode', before: 'unknown', after: 'yes' }],
            }),
          },
        },
        { operation: 'tui.pair', reply: lease },
      ],
    },
  ],
})
