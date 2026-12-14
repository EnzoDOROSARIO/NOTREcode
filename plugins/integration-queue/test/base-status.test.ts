import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Array, Effect, FileSystem, Option, Path, Ref, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { BaseStatusRules, makeBaseHold, makeBaseStatusStore } from '../src/base-status.ts'
import { makeLandingLedger } from '../src/landing-ledger.ts'

/**
 * The tree-health circuit breaker (refusal-drop C1): base-status records from known reds and a test map, and the hold
 * that keeps ordinary lines out of the gate while the newest main is confirmed red on what they touch. A real ledger and
 * store in a scratch folder, under a fixed clock for the hold's cap.
 */
const nowMillis = Date.parse('2026-12-13T22:00:00')
const red1 = 'a'.repeat(40)
const red2 = 'b'.repeat(40)
const green3 = 'c'.repeat(40)

const knownReds = (sha: string, checked: ReadonlyArray<string>, reds: ReadonlyArray<string>) =>
  `main ${sha} 2026-12-13 22:00:00\n${checked.map(file => `checked ${file}\n`).join('')}${reds.map(id => `red ${id}\n`).join('')}`

/** A test map where `apps/a.test.ts` imports `apps/src/a.ts` and reads `apps/data/a.json`; `apps/c.test.ts` is unknown. */
const dependencies = JSON.stringify({
  version: 2,
  projects: {
    unit: {
      modules: ['apps/src/a.ts', 'vitest.config.ts', 'apps/src/b.ts'],
      config: { at: 1, deps: [1] },
      files: { 'apps/a.test.ts': { at: 1, deps: [0] }, 'apps/b.test.ts': { at: 1, deps: [2] } },
    },
  },
})
const reads = JSON.stringify({ version: 1, files: { 'apps/a.test.ts': { read: ['apps/data/a.json'], listed: [], probed: [] } } })

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const fixture = Effect.fnUntraced(function* (mode: 'shadow' | 'on' = 'on') {
  yield* TestClock.setTime(nowMillis)
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-base-status-' })
  const map = path.join(directory, 'test-map')
  yield* fs.makeDirectory(map)
  yield* fs.writeFileString(path.join(map, 'dependencies.json'), dependencies)
  yield* fs.writeFileString(path.join(map, 'reads.json'), reads)
  const store = yield* makeBaseStatusStore({ directory })
  const ledger = yield* makeLandingLedger({ directory })
  const main = yield* Ref.make(red1.slice(0, 12))
  const files = new Map<string, ReadonlyArray<string>>()
  const logged: Array<string> = []
  const hold = yield* makeBaseHold({
    mode,
    log: text => Effect.sync(() => logged.push(text.replace(/^=== \S+ \S+ /u, ''))),
    ledger,
    store,
    main: Ref.get(main),
    lineFiles: branch => Effect.succeed(Option.fromNullishOr(files.get(branch))),
    maxHoldSeconds: 7200,
    skip: () => false,
  })
  const states = Effect.map(ledger.latest, rows => rows.map(row => `${String(row.seq)} ${row.state} ${row.detail.split(':')[0] ?? ''}`))

  return { fs, path, directory, map, store, ledger, main, files, hold, states, logged }
})

describe('base status', () => {
  it('counts a red only when its file ran on that sha, and strips line numbers from diagnostics', () => {
    const partial = BaseStatusRules.knownReds(knownReds(red1, ['apps/a.test.ts'], ['apps/a.test.ts > x', 'apps/old.test.ts > carried']))
    assert.deepStrictEqual(
      Option.map(partial, found => [found.complete, found.reds]),
      Option.some([false, ['apps/a.test.ts > x']]),
    )
    const whole = BaseStatusRules.knownReds(knownReds(red1, ['*'], ['apps/old.test.ts > y']))
    assert.deepStrictEqual(
      Option.map(whole, found => [found.complete, found.reds]),
      Option.some([true, ['apps/old.test.ts > y']]),
    )
    assert.isTrue(Option.isNone(BaseStatusRules.knownReds('no header\nred x.test.ts > y\n')))
    assert.strictEqual(BaseStatusRules.fingerprint('plugins/x/src/y.ts:12:5 no-unused  `a` is unused'), 'plugins/x/src/y.ts no-unused `a` is unused')
    assert.strictEqual(BaseStatusRules.answer(Option.none()), 'unknown')
  })

  it.effect('writes one record per sha with each red file inputs, merges a gate into it and lets main-check replace it', () =>
    run(
      Effect.gen(function* () {
        const { store, map } = yield* fixture()
        const first = yield* store.importKnownReds(
          knownReds(red1, ['apps/a.test.ts', 'apps/c.test.ts'], ['apps/a.test.ts > x', 'apps/c.test.ts > z']),
          Option.some(map),
        )
        const record = Option.getOrThrow(first)
        assert.strictEqual(record.source, 'gate')
        assert.deepStrictEqual(record.inputs, {
          'apps/a.test.ts': ['apps/a.test.ts', 'apps/src/a.ts', 'vitest.config.ts', 'apps/data/a.json'],
          'apps/c.test.ts': null,
        })
        yield* store.record({
          sha: red1,
          source: 'gate',
          complete: false,
          checked: [],
          reds: [],
          diagnostics: ['apps/src/a.ts:3:1 lint/x boom'],
          map: Option.none(),
        })
        assert.strictEqual(
          BaseStatusRules.answer(yield* store.read(red1.slice(0, 12))),
          'red apps/a.test.ts > x\napps/c.test.ts > z\napps/src/a.ts lint/x boom',
        )
        yield* store.importKnownReds(knownReds(red1, ['*'], []), Option.some(map))
        // The red ids a complete main-check seed replaces; a diagnostic a writer saw on that same sha stays (the tree
        // is the same tree), which is what M3's comparison reads on the next gate.
        assert.strictEqual(BaseStatusRules.answer(yield* store.read(red1)), 'red apps/src/a.ts lint/x boom')
        assert.strictEqual(BaseStatusRules.answer(yield* store.read('dddddddd')), 'unknown')
        // A gate's view of a few files green is no green for the tree, and a red carried from the last main no red.
        yield* store.importKnownReds(knownReds(red2, [], ['apps/a.test.ts > carried']), Option.some(map))
        assert.strictEqual(BaseStatusRules.answer(yield* store.read(red2)), 'unknown')
      }),
    ),
  )

  it.effect('holds what touches the red inputs, lets a fix through first and the rest by, and wakes the held lines once', () =>
    run(
      Effect.gen(function* () {
        const { store, map, ledger, main, files, hold, states } = yield* fixture()
        yield* store.importKnownReds(knownReds(red1, ['*'], ['apps/a.test.ts > x']), Option.some(map))
        files.set('l-touch', ['apps/data/a.json'])
        files.set('l-other', ['apps/src/b.ts'])
        files.set('l-fix-a', ['apps/src/a.ts'])
        files.set('l-test', ['apps/a.test.ts'])
        for (const branch of ['l-touch', 'l-other', 'l-fix-a', 'l-unknown', 'l-test']) yield* ledger.enqueue(branch, 'test')
        yield* hold.review()
        assert.deepStrictEqual(yield* states, ['1 held held', '2 queued by=test', '3 queued by=test', '4 held held', '5 queued by=test'])
        // The fixes go first: the l-fix- branch and the line that changes the red test file; then FIFO.
        assert.deepStrictEqual(yield* hold.order(['2:l-other', '3:l-fix-a', '5:l-test']), ['3:l-fix-a', '5:l-test', '2:l-other'])
        // A later sha still red there, or one nothing recorded yet, keeps them held.
        yield* Ref.set(main, red2.slice(0, 12))
        yield* hold.review()
        yield* store.importKnownReds(knownReds(red2, ['*'], ['apps/a.test.ts > x']), Option.some(map))
        yield* hold.review()
        assert.deepStrictEqual(Array.filter(yield* states, line => line.includes('held')).length, 2)
        // A gate on the next sha that never ran the red file wakes nothing; main-check's green run there wakes both,
        // oldest first, and nothing holds them again.
        yield* Ref.set(main, green3.slice(0, 12))
        yield* store.importKnownReds(knownReds(green3, ['apps/b.test.ts'], []), Option.some(map))
        yield* hold.review()
        assert.deepStrictEqual(Array.filter(yield* states, line => line.includes('held')).length, 2)
        yield* store.importKnownReds(knownReds(green3, ['*'], []), Option.some(map))
        yield* hold.review()
        yield* hold.review()
        assert.deepStrictEqual(yield* states, ['1 queued woken', '2 queued by=test', '3 queued by=test', '4 queued woken', '5 queued by=test'])
        const woken = Array.filter(yield* ledger.rows, row => row.detail.startsWith('woken'))
        assert.deepStrictEqual(
          woken.map(row => row.seq),
          [1, 4],
        )
      }),
    ),
  )

  it.effect('in shadow mode logs each decision it would take once and changes neither the ledger nor the order', () =>
    run(
      Effect.gen(function* () {
        const { store, map, ledger, files, hold, states, logged } = yield* fixture('shadow')
        yield* store.importKnownReds(knownReds(red1, ['*'], ['apps/a.test.ts > x']), Option.some(map))
        files.set('l-touch', ['apps/src/a.ts'])
        files.set('l-other', ['apps/src/b.ts'])
        files.set('l-fix-a', ['apps/src/a.ts'])
        for (const branch of ['l-touch', 'l-other', 'l-fix-a']) yield* ledger.enqueue(branch, 'test')
        yield* hold.review()
        yield* hold.review()
        assert.deepStrictEqual(yield* states, ['1 queued by=test', '2 queued by=test', '3 queued by=test'])
        assert.deepStrictEqual(yield* hold.order(['1:l-touch', '2:l-other', '3:l-fix-a']), ['1:l-touch', '2:l-other', '3:l-fix-a'])
        assert.deepStrictEqual(
          logged.map(line => line.split(':')[0]),
          ['hold (shadow)', 'hold (shadow)'],
        )
        assert.isTrue(logged[0]?.includes('1 l-touch would be held: main aaaaaaaaaaaa red in [apps/a.test.ts]'))
        assert.isTrue(logged[1]?.includes('3 l-fix-a would be moved to the head as a fix'))
      }),
    ),
  )

  it.effect('dispatches a line held past the cap with a note, and never holds it again', () =>
    run(
      Effect.gen(function* () {
        const { store, map, ledger, files, hold, states } = yield* fixture()
        yield* store.importKnownReds(knownReds(red1, ['*'], ['apps/b.test.ts > y']), Option.some(map))
        files.set('l-b', ['apps/src/b.ts'])
        yield* ledger.enqueue('l-b', 'test')
        yield* hold.review()
        yield* TestClock.adjust('119 minutes')
        yield* hold.review()
        assert.deepStrictEqual(yield* states, ['1 held held'])
        yield* TestClock.adjust('2 minutes')
        yield* hold.review()
        yield* hold.review()
        const last = Option.getOrThrow(Array.last(yield* ledger.latest))
        assert.deepStrictEqual([last.state, last.detail.split(';')[0]], ['queued', 'hold over 120 min: dispatching anyway'])
      }),
    ),
  )
})
