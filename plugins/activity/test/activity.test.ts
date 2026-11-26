import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, contribute, definePlugin, makeKernel, whenLoaded } from '@maocode/kernel'
import { Effect, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { ActivityFailure, type ActivityEntry, type ActivityLevel, activityList, activityScan } from '../src/contracts.ts'
import { activityExposureEntries, activityPanel } from '../src/exposures.ts'
import { activityPlugin } from '../src/index.ts'
import { parseSince } from '../src/since.ts'

/**
 * `activity.list` is the one read that fans out over owner-contributed kinds, newest first. These fixtures stand in for
 * the owners chunks B and C wire later: each contributes the `activity.scan` impl of its kind, so the fan-out, the
 * per-kind reports, the shared filters and the grant check are tested without a real source.
 */

/** One fixture row, with the fields an owner may leave empty spelled out. */
const row = (
  kind: string,
  key: string,
  at: number,
  level: ActivityLevel,
  title: string,
  fields: { readonly detail?: string; readonly thread?: string; readonly project?: string; readonly inspect?: string } = {},
): ActivityEntry => ({
  id: `${kind}:${key}`,
  kind,
  at,
  level,
  title,
  detail: fields.detail ?? null,
  thread: fields.thread ?? null,
  project: fields.project ?? null,
  inspect: fields.inspect ?? null,
})

/** Distinct `at` values across two kinds, so "newest first" is a real merge and not a concatenation. */
const fixtures = {
  'fix-a': [
    row('fix-a', 'a-newest', 5_000_000, 'info', 'a newest', { thread: 'thread-1', inspect: 'mao runs inspect fix-a' }),
    row('fix-a', 'a-error', 4_000_000, 'error', 'a error', { detail: 'the fixture owner said why', project: '/repo/a' }),
    row('fix-a', 'a-old', 1_000, 'info', 'a old'),
  ],
  'fix-b': [row('fix-b', 'b-warn', 4_500_000, 'warn', 'b warn', { thread: 'thread-2' }), row('fix-b', 'b-oldest', 0, 'info', 'b oldest')],
  // Owned by the fixture, restricted by `activityKindReads`: its read is `server.history`.
  session: [row('session', 's-1', 3_000_000, 'info', 'a fixture session connected')],
  // Owned by the fixture, absent from `activityKindReads`: it declares no read a grant can cover.
  'fix-unlisted': [row('fix-unlisted', 'u-1', 3_500_000, 'info', 'an unlisted kind')],
  'fix-long': [row('fix-long', 'long', 6_000_000, 'info', 'x'.repeat(300), { detail: 'y'.repeat(600) })],
} satisfies Readonly<Record<string, ReadonlyArray<ActivityEntry>>>

type FixtureKind = keyof typeof fixtures

/** Records which kinds reached their owner, so a withheld kind proves it was never scanned. */
const fixturePlugin = (scans: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: 'activity-fixture',
    version: '1.0.0',
    setup: Effect.sync(() => {
      const scanOf = (kind: FixtureKind) =>
        whenLoaded(
          contribute(activityScan).impl({
            name: kind,
            match: { keys: [kind] },
            run: () => Ref.update(scans, previous => [...previous, kind]).pipe(Effect.as(fixtures[kind])),
          }),
        )
      return [
        scanOf('fix-a'),
        scanOf('fix-b'),
        scanOf('session'),
        scanOf('fix-unlisted'),
        scanOf('fix-long'),
        whenLoaded(
          contribute(activityScan).impl({
            name: 'fix-boom',
            match: { keys: ['fix-boom'] },
            run: () =>
              Effect.andThen(
                Ref.update(scans, previous => [...previous, 'fix-boom']),
                Effect.fail(new ActivityFailure({ message: 'the fix-boom owner could not read its state', hint: 'Run mao health list.' })),
              ),
          }),
        ),
      ]
    }),
  })

/** The plugin under test with the fixture owners and exactly the kinds it should fan out over. */
const withKernel = (options: { readonly scans: Ref.Ref<ReadonlyArray<string>>; readonly kinds: ReadonlyArray<string> }) =>
  makeKernel([fixturePlugin(options.scans), activityPlugin({ kinds: options.kinds })])

const ids = (entries: ReadonlyArray<ActivityEntry>) => entries.map(entry => entry.id)

describe('activity.list', () => {
  it.effect('merges two kinds newest first and cuts to the limit, reporting each kind', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['fix-a', 'fix-b'] })
      const listed = yield* kernel.invoke(activityList, { limit: 2 })
      assert.deepStrictEqual(ids(listed.entries), ['fix-a:a-newest', 'fix-b:b-warn'])
      assert.deepStrictEqual(listed.kinds, [
        { kind: 'fix-a', state: 'ok', count: 3, message: null },
        { kind: 'fix-b', state: 'ok', count: 2, message: null },
      ])
      assert.deepStrictEqual(listed.entries[0], {
        id: 'fix-a:a-newest',
        kind: 'fix-a',
        at: 5_000_000,
        level: 'info',
        title: 'a newest',
        detail: null,
        thread: 'thread-1',
        project: null,
        inspect: 'mao runs inspect fix-a',
      })
    }).pipe(Effect.scoped),
  )

  it.effect('reports a kind with no owner as unavailable and a failing owner as failed, never as an empty kind', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['fix-a', 'fix-boom', 'nobody'] })
      const listed = yield* kernel.invoke(activityList, {})
      assert.deepStrictEqual(ids(listed.entries), ['fix-a:a-newest', 'fix-a:a-error', 'fix-a:a-old'])
      const [fixA, boom, nobody] = listed.kinds
      assert.deepStrictEqual(fixA, { kind: 'fix-a', state: 'ok', count: 3, message: null })
      if (boom === undefined || nobody === undefined) return assert.fail('every configured kind answers a report')
      assert.strictEqual(boom.state, 'failed', 'a failing owner is failed, not an empty kind')
      assert.strictEqual(boom.count, 0)
      assert.include(boom.message ?? '', 'the fix-boom owner could not read its state')
      assert.deepStrictEqual(nobody, {
        kind: 'nobody',
        state: 'unavailable',
        count: 0,
        message: 'Enable the plugin that owns nobody activity, or drop it from activity.kinds.',
      })
    }).pipe(Effect.scoped),
  )

  it.effect('applies since, level, thread and project to the merged timeline', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['fix-a', 'fix-b'] })
      // The clock starts at zero: two hours in, `1h` keeps only rows at or after 3 600 000.
      yield* TestClock.adjust('2 hours')
      assert.deepStrictEqual(ids((yield* kernel.invoke(activityList, { since: '1h' })).entries), ['fix-a:a-newest', 'fix-b:b-warn', 'fix-a:a-error'])
      assert.deepStrictEqual(ids((yield* kernel.invoke(activityList, { level: 'warn' })).entries), ['fix-b:b-warn', 'fix-a:a-error'])
      assert.deepStrictEqual(ids((yield* kernel.invoke(activityList, { level: 'error' })).entries), ['fix-a:a-error'])
      assert.deepStrictEqual(ids((yield* kernel.invoke(activityList, { thread: 'thread-2' })).entries), ['fix-b:b-warn'])
      assert.deepStrictEqual(ids((yield* kernel.invoke(activityList, { project: '/repo/a' })).entries), ['fix-a:a-error'])
      assert.deepStrictEqual(ids((yield* kernel.invoke(activityList, { kinds: ['fix-b'] })).entries), ['fix-b:b-warn', 'fix-b:b-oldest'])
    }).pipe(Effect.scoped),
  )

  it.effect('truncates a title to 200 characters and a detail to 500 in the timeline', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['fix-long'] })
      const [entry] = (yield* kernel.invoke(activityList, {})).entries
      assert.strictEqual(entry?.title.length, 200)
      assert.strictEqual(entry?.detail?.length, 500)
    }).pipe(Effect.scoped),
  )

  it.effect('withholds a kind the caller may not read, and never scans it', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['fix-a', 'session', 'fix-unlisted', 'nobody'] })
      const grant = new Set(['activity.list', 'runs.list'])
      const listed = yield* kernel.invoke(activityList, {}).pipe(Effect.provideService(CallerGrant, grant))
      assert.deepStrictEqual(listed.entries, [], 'a withheld kind contributes no rows')
      assert.deepStrictEqual(
        listed.kinds.map(report => [report.kind, report.state, report.count]),
        [
          ['fix-a', 'withheld', 0],
          ['session', 'withheld', 0],
          ['fix-unlisted', 'withheld', 0],
          ['nobody', 'withheld', 0],
        ],
      )
      const session = listed.kinds.find(report => report.kind === 'session')
      assert.include(session?.message ?? '', 'server.history', 'the hint names the read to grant')
      assert.include(session?.message ?? '', 'Ask an admin', 'the hint says what to do')
      const unlisted = listed.kinds.find(report => report.kind === 'fix-unlisted')
      assert.include(unlisted?.message ?? '', 'declares no read', 'a kind absent from the table fails closed')
      assert.deepStrictEqual(yield* Ref.get(scans), [], 'no withheld kind reached its owner')
    }).pipe(Effect.scoped),
  )

  it.effect('scans every kind for a local caller, who carries no grant', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['session', 'fix-unlisted'] })
      const listed = yield* kernel.invoke(activityList, {})
      assert.deepStrictEqual(
        listed.kinds.map(report => [report.kind, report.state]),
        [
          ['session', 'ok'],
          ['fix-unlisted', 'ok'],
        ],
      )
      assert.deepStrictEqual((yield* Ref.get(scans)).toSorted(), ['fix-unlisted', 'session'])
    }).pipe(Effect.scoped),
  )

  it.effect('rejects an unparseable since and a zero limit at the boundary', () =>
    Effect.gen(function* () {
      const scans = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* withKernel({ scans, kinds: ['fix-a'] })
      // The encoded boundary is what a CLI, an MCP client or a peer crosses: an in-process caller is a decoded type.
      const badSince = yield* Effect.flip(kernel.invokeEncoded('activity.list', { since: '2x' }))
      assert.strictEqual(badSince._tag, 'InvalidInput')
      const badLimit = yield* Effect.flip(kernel.invokeEncoded('activity.list', { limit: 0 }))
      assert.strictEqual(badLimit._tag, 'InvalidInput')
    }).pipe(Effect.scoped),
  )
})

describe('activity.since', () => {
  it('parses minutes, hours and days', () => {
    assert.strictEqual(parseSince('30m'), 1_800_000)
    assert.strictEqual(parseSince('2h'), 7_200_000)
    assert.strictEqual(parseSince('7d'), 604_800_000)
  })
})

describe('activity exposures', () => {
  it('offers activity.list as a tool, keeps the scan internal, and declares the Activity panel', () => {
    assert.deepStrictEqual(
      activityExposureEntries.map(entry => `${entry._tag}:${entry.operation}`),
      ['Tool:activity.list', 'Internal:activity.scan'],
    )
    assert.deepStrictEqual(activityPanel, {
      _tag: 'PanelKind',
      plugin: 'activity',
      id: 'activity',
      title: 'Activity',
      icon: 'clock',
      multiple: true,
      source: { _tag: 'Module', path: 'ui/activity.js' },
    })
  })
})
