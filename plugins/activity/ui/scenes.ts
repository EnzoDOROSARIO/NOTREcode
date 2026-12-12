import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { ActivityEntry, KindReport } from '../src/contracts.ts'

/**
 * The Activity panel's scenes (`plugins/activity/src/ui/activity.ts`, plans/sandbox.md chunk A): nothing
 * in the window with every kind read, the read still in flight, a read that failed, and the timeline a person meets — one
 * row per kind, with the kind the caller may not read reported beside the rows. A scene answers `activity.list` with the
 * output it sends, so the browser showcase, the screenshot runner and the scene test all render the same rows through the
 * real panel.
 *
 * A moment in a capture never moves: the fixtures were written against one fixed clock, and `activity.list` is asked for
 * "the last 100" rather than a window, so no row ages out. `activity-loading` declares no fixture on purpose — its read
 * never settles, which is what the loading scene shows. `activity-phone` draws the populated scene at 390 px.
 */

const now = 1_766_000_000_000

const entry = (input: {
  readonly id: string
  readonly kind: string
  readonly at: number
  readonly level: ActivityEntry['level']
  readonly title: string
  readonly detail?: string
  readonly inspect?: string
}): ActivityEntry => ({
  id: input.id,
  kind: input.kind,
  at: input.at,
  level: input.level,
  title: input.title,
  detail: input.detail ?? null,
  thread: 't1',
  project: 'notrecode',
  inspect: input.inspect ?? null,
})

const kind = (input: { readonly kind: string; readonly state: KindReport['state']; readonly count: number; readonly message?: string }): KindReport => ({
  kind: input.kind,
  state: input.state,
  count: input.count,
  message: input.message ?? null,
})

const entries: ReadonlyArray<ActivityEntry> = [
  entry({
    id: 'run:run_7f3a',
    kind: 'run',
    at: now - 100_000,
    level: 'error',
    title: 'turn failed: the model call timed out',
    detail: 'The provider answered after the run gave up waiting; the turn can be resumed.',
    inspect: 'notre runs show run_7f3a',
  }),
  entry({
    id: 'decision:dec_5c1d',
    kind: 'decision',
    at: now - 200_000,
    level: 'warn',
    title: 'agent asked before writing src/app.ts',
    detail: 'The policy defers a write outside the thread workspace to the person at the keyboard.',
    inspect: 'notre traces list',
  }),
  entry({
    id: 'health:usage.record|the usage write failed',
    kind: 'health',
    at: now - 300_000,
    level: 'warn',
    title: 'the usage write failed',
    detail: 'Recorded as a background failure; usage.report may be short one call.',
    inspect: 'health.list',
  }),
  entry({
    id: 'trigger:trg_nightly',
    kind: 'trigger',
    at: now - 400_000,
    level: 'info',
    title: 'nightly-review fired',
    inspect: 'notre triggers history trg_nightly',
  }),
  entry({
    id: 'plugin:@notrecode/skills@3',
    kind: 'plugin',
    at: now - 500_000,
    level: 'info',
    title: 'skills generation 3 loaded',
    detail: 'Loaded from content hash 9c1f; the previous generation drained.',
    inspect: 'notre plugins history',
  }),
  entry({
    id: 'session:srv_42',
    kind: 'session',
    at: now - 600_000,
    level: 'info',
    title: 'server session srv_42 opened',
    inspect: 'notre server history',
  }),
]

/** Every kind read and nothing in it: the panel's own empty line, not a kind report. */
const quiet: ReadonlyArray<KindReport> = [
  kind({ kind: 'run', state: 'ok', count: 0 }),
  kind({ kind: 'decision', state: 'ok', count: 0 }),
  kind({ kind: 'trace', state: 'ok', count: 0 }),
  kind({ kind: 'health', state: 'ok', count: 0 }),
  kind({ kind: 'trigger', state: 'ok', count: 0 }),
  kind({ kind: 'plugin', state: 'ok', count: 0 }),
  kind({ kind: 'session', state: 'ok', count: 0 }),
]

/**
 * The kinds beside the rows: `decision` names what another participant did without recording which, so a caller that is
 * not the installation owner is given no rows from it and the kind says so — the line the panel prints above the list.
 * `trace` has no owner on this installation (the observability plugin is off): the notice that offers the plugins.
 */
const reports: ReadonlyArray<KindReport> = [
  kind({ kind: 'run', state: 'ok', count: 1 }),
  kind({
    kind: 'decision',
    state: 'withheld',
    count: 0,
    message: 'You are not the installation owner: a decision names what another participant did.',
  }),
  kind({ kind: 'trace', state: 'unavailable', count: 0, message: 'Enable the plugin that owns trace activity, or drop it from activity.kinds.' }),
  kind({ kind: 'health', state: 'ok', count: 1 }),
  kind({ kind: 'trigger', state: 'ok', count: 1 }),
  kind({ kind: 'plugin', state: 'ok', count: 1 }),
  kind({ kind: 'session', state: 'ok', count: 1 }),
]

const timeline = (rows: ReadonlyArray<ActivityEntry>, kinds: ReadonlyArray<KindReport>) => ({ ok: true as const, output: { entries: rows, kinds } })

export default defineScenes({
  plugin: 'activity',
  scenes: [
    {
      id: 'activity-empty',
      label: 'Nothing happened in this window',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'activity.list', reply: timeline([], quiet) }],
    },
    { id: 'activity-loading', label: 'Reading the timeline', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'activity-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'activity.list', reply: { ok: false, error: 'ActivityStoreError: database is locked — check the SQLite file' } }],
    },
    {
      id: 'activity-populated',
      label: 'One row per kind, with the kind this reader may not see reported beside them',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'activity.list', reply: timeline(entries, reports) }],
    },
    {
      id: 'activity-phone',
      label: 'The timeline on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: [{ operation: 'activity.list', reply: timeline(entries, reports) }],
    },
  ],
})
