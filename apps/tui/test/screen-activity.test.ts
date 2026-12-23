import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type Connection } from '@notrecode/sdk'
import { Clock, Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
// The contracts module the runtime loads through `@notrecode/activity`: this app does not depend on the package itself.
import { type ActivityEntry, activityScan } from '../../../plugins/activity/src/contracts.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Activity screen (channel-parity rank 7, the TUI half): one timeline of what happened in this installation, the same
 * `activity.list` read `notre activity` prints. Newest first, `w` and `e` narrow it by level, and Enter on an entry that names
 * a thread opens that thread. Two kinds have an owner here (a fixture contributing the internal `activity.scan` seam), and
 * the real activity plugin fans out over them, so the screen is proven against the merge it really renders.
 */

const minutes = 60_000

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** The fixture's kinds: `note` and `build`, the two `activity.list` is configured to fan out over on this scratch home. */
const note = 'note'
const build = 'build'

/** A seeded entry, aged from the scan's own clock: `2m ago` stays `2m ago` however long the test runs. */
type Seed = Omit<ActivityEntry, 'at'> & { readonly ageMs: number }

const entry = (fields: Pick<Seed, 'id' | 'kind' | 'ageMs' | 'level' | 'title'> & Partial<Omit<Seed, 'id' | 'kind' | 'ageMs' | 'level' | 'title'>>): Seed => ({
  detail: null,
  thread: null,
  project: null,
  inspect: null,
  ...fields,
})

/**
 * An owner of two kinds, the way runs and observability own theirs: it contributes the internal `activity.scan` seam
 * matched on its kind and reads the entries the test seeded, stamped against the clock the scan runs on.
 */
const fixture = (seeds: Ref.Ref<ReadonlyArray<Seed>>) => {
  const scan = (kind: string) =>
    whenLoaded(
      contribute(activityScan).impl({
        name: `${kind}-fixture`,
        match: { keys: [kind] },
        run: input =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis

            return (yield* Ref.get(seeds))
              .map(({ ageMs, ...seed }): ActivityEntry => ({ ...seed, at: now - ageMs }))
              .filter(row => row.kind === kind && (input.since === null || row.at >= input.since))
              .toSorted((left, right) => right.at - left.at)
              .slice(0, input.limit)
          }),
      }),
    )
  return definePlugin({
    id: 'activity-fixture',
    version: '0.1.0',
    operations: [],
    setup: Effect.succeed([scan(note), scan(build)]),
  })
}

/** The real connection, with every call it carries kept: what the screen sent is what the test reads, not a mock. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<Call>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, { operation, input }]),
      inner.invokeEncoded(operation, input),
    ),
})

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'activity' && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** The rows the screen drew: their keys are the entries' own ids, in the order a person reads them. */
const keysOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.map(row => row.key) : [])

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false }, activity: { config: { kinds: [note, build] } } } } }

describe('the activity screen', () => {
  live(
    'lists one timeline newest first, narrows it to warnings and errors, and opens the thread an entry names',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const entries = yield* Ref.make<ReadonlyArray<Seed>>([])
        const home = yield* scratchHome(config)
        const inner = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
          plugins: [fixture(entries)],
        })
        yield* Effect.addFinalizer(() => inner.close)
        const connection = recorded(inner, calls)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        // A thread is created by its first message; one entry below names it, so Enter on that row has a thread to open.
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')
        yield* term.type('where did the build go')
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.selected !== null && settled(seen) && seen.model.run === null && seen.text.includes('✓ done'),
          'the thread and its settled turn',
        )
        // SAFETY: `threads.list` answers `{ threads: Thread[] }`; this test reads the one id it created.
        const listed = (yield* connection.invokeEncoded('threads.list', {})) as { readonly threads: ReadonlyArray<{ readonly id: string }> }
        const threadId = listed.threads[0]?.id ?? ''
        assert.notStrictEqual(threadId, '', 'the first message created the thread')

        // Two owners, four entries across two kinds; only the newest names a thread.
        yield* Ref.set(entries, [
          entry({
            id: 'build:frontend',
            kind: build,
            ageMs: 2 * minutes,
            level: 'error',
            title: 'frontend build failed',
            detail: 'tsc exited 2',
            thread: threadId,
            inspect: 'notre runs show run_01',
          }),
          entry({
            id: 'note:release',
            kind: note,
            ageMs: 15 * minutes,
            level: 'warn',
            title: 'release note is still a draft',
            detail: 'the changelog has an empty section',
          }),
          entry({ id: 'note:review', kind: note, ageMs: 40 * minutes, level: 'info', title: 'review requested on #412' }),
          entry({ id: 'build:docs', kind: build, ageMs: 3 * 60 * minutes, level: 'info', title: 'docs built' }),
        ])

        // `/activity` opens the timeline: one row per entry, newest first, the two kinds merged by `activity.list`.
        yield* term.type('/activity')
        yield* frameMatching(frames, seen => seen.text.includes('/activity') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length === 4, 'the four entries')
        assert.deepStrictEqual(keysOf(opened), ['build:frontend', 'note:release', 'note:review', 'build:docs'], 'newest first, both kinds merged')
        assert.include(opened.text, 'Activity · 4', 'the box names the screen and how many entries it holds')
        assert.include(opened.text, '✗ frontend build failed', 'an error is marked')
        assert.include(opened.text, '! release note is still a draft', 'a warning is marked, not hidden')
        assert.include(opened.text, '2m ago', 'an entry says how long ago it happened')
        assert.include(opened.text, '3h ago')
        assert.include(opened.text, '[w] Warn and up  [e] Errors', 'the level keys are offered')
        yield* snapshot('activity', opened)

        // `e` reads the same timeline with `level: 'error'`: only the error is left.
        const beforeErrors = (yield* Ref.get(calls)).filter(call => call.operation === 'activity.list').length
        yield* term.type('e')
        const errors = yield* frameMatching(frames, seen => shows(seen, 'errors, last 7 days · 1 entry'), 'only the errors')
        assert.include(errors.text, 'frontend build failed')
        assert.notInclude(errors.text, 'release note is still a draft', 'the warning dropped')
        assert.notInclude(errors.text, 'review requested on #412', 'the info entries dropped')
        assert.include(errors.text, 'tsc exited 2', 'the detail reads in the result')
        assert.include(errors.text, '→ notre runs show run_01', 'the command that digs in is named')
        const afterErrors = (yield* Ref.get(calls)).filter(call => call.operation === 'activity.list')
        assert.strictEqual(afterErrors.length, beforeErrors + 1, 'one read, no reload')
        assert.deepStrictEqual(afterErrors.at(-1), { operation: 'activity.list', input: { since: '7d', level: 'error' } })
        yield* snapshot('activity-errors', errors)

        // Esc goes back to the timeline, reloaded; `w` keeps warnings and errors and drops the info rows.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length === 4, 'the timeline after the result')
        yield* term.type('w')
        const warnings = yield* frameMatching(frames, seen => shows(seen, 'warn or above, last 7 days · 2 entries'), 'warnings and errors')
        assert.include(warnings.text, 'frontend build failed')
        assert.include(warnings.text, 'release note is still a draft')
        assert.notInclude(warnings.text, 'review requested on #412')
        assert.deepStrictEqual((yield* Ref.get(calls)).filter(call => call.operation === 'activity.list').at(-1), {
          operation: 'activity.list',
          input: { since: '7d', level: 'warn' },
        })
        yield* snapshot('activity-warnings', warnings)

        // Enter on the entry that names a thread opens that thread: the timeline is a way into the work it lists.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length === 4, 'the timeline again')
        yield* term.press('return')
        const openedThread = yield* frameMatching(
          frames,
          seen => seen.model.selected === threadId && seen.model.overlay._tag === 'None' && settled(seen),
          'the thread the entry names',
        )
        assert.include(openedThread.text, 'where did the build go', 'the thread the entry named is open')

        // Enter on an entry that names no thread reads its kind again and prints every entry in full.
        yield* term.type('/activity')
        yield* frameMatching(frames, seen => seen.text.includes('/activity') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length === 4, 'the timeline once more')
        yield* term.press('down')
        yield* term.press('return')
        const detail = yield* frameMatching(frames, seen => shows(seen, 'every note entry, last 7 days'), 'the entry in full')
        assert.include(detail.text, 'release note is still a draft')
        assert.include(detail.text, 'the changelog has an empty section', 'the detail only the entry carries')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'activity.list').at(-1),
          { operation: 'activity.list', input: { since: '7d', kinds: [note] } },
          'the read is narrowed to the entry’s own kind',
        )
        yield* snapshot('activity-detail', detail)

        // The same timeline at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the timeline after the detail')
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('activity-wide', wide)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
