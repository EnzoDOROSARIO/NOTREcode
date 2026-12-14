import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Array, Effect, FileSystem, Option, Path, Schema, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { makeBaseStatusStore } from '../src/base-status.ts'
import { QueueConfigRules } from '../src/landing-config.ts'
import { makePostMergeJob, PostMergeIncident, PostMergeRules } from '../src/post-merge.ts'
import { postMergeFamilies } from '../src/post-merge-plan.ts'

/**
 * X1, the scoped post-merge backstop: only checks whose red M1 can scope by dependency move here, the culprit is
 * confirmed on its parent and itself from main-check's records, and the first line is SHADOW: it logs what it would
 * revert and records the escape, and never calls the revert.
 */
const nowMillis = Date.parse('2026-12-14T16:00:00')
const day = (letter: string) => letter.repeat(40)
const check = 'verification/test/feature-map.test.ts'
const redId = `${check} > feature map > the committed map parses`
const decodeIncident = Schema.decodeUnknownOption(Schema.fromJsonString(PostMergeIncident))

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const configOf = (input: { readonly fleet: string; readonly state: string; readonly mode?: string | undefined }) => {
  const lines = [
    `fleet=${input.fleet}`,
    `state=${input.state}`,
    `repo=${input.state}/repo`,
    `checkout=${input.state}/checkout`,
    'main_check_leads=lead-a lead-b',
    'host m1,config=/m1/lander.conf',
  ]
  if (input.mode !== undefined) lines.push(`post_merge=${input.mode}`)
  const decoded = QueueConfigRules.decode(`${input.fleet}/landq.conf`, lines.join('\n'), () => Option.none())
  if ('message' in decoded) throw new Error(decoded.message)
  return decoded
}

const dependencies = JSON.stringify({
  projects: {
    unit: {
      modules: ['verification/src/scratch/feature-map.ts', '.agents/skills/verify-notrecode/references/feature-map.md'],
      files: { [check]: { deps: [0, 1] } },
    },
  },
})
const reads = JSON.stringify({ files: { [check]: { read: [], listed: [], probed: [] } } })

interface Plant {
  readonly mode?: string | undefined
  readonly commits: ReadonlyArray<string>
  readonly red: ReadonlyArray<string>
  readonly lastGreen: string
  readonly changed?: Readonly<Record<string, ReadonlyArray<string>>>
  readonly redCommits?: ReadonlyArray<string>
  readonly previous?: ReadonlyArray<typeof PostMergeIncident.Type>
  readonly tip?: string
}

const fixture = Effect.fnUntraced(function* (plant: Plant) {
  yield* TestClock.setTime(nowMillis)
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-post-merge-' })
  const fleet = path.join(root, 'fleet')
  const state = path.join(root, 'state')
  const map = path.join(state, 'test-map')
  yield* fs.makeDirectory(path.join(fleet, 'main-system'), { recursive: true })
  yield* fs.makeDirectory(path.join(fleet, 'main-check'), { recursive: true })
  yield* fs.makeDirectory(map, { recursive: true })
  yield* fs.writeFileString(path.join(map, 'dependencies.json'), dependencies)
  yield* fs.writeFileString(path.join(map, 'reads.json'), reads)
  yield* fs.writeFileString(path.join(map, 'tree-guards.txt'), 'apps/web/test/styles.test.ts\n')
  yield* fs.writeFileString(path.join(fleet, 'main-check', 'last-green'), `${plant.lastGreen}\n`)
  yield* fs.writeFileString(path.join(fleet, 'main-system', 'reds.txt'), '')
  const tip = plant.tip ?? plant.commits.at(-1) ?? plant.lastGreen
  const known = ['main ' + tip + ' 2026-12-14 16:00:00', 'checked *', ...plant.red.map(id => `red ${id}`), ''].join('\n')
  yield* fs.writeFileString(path.join(fleet, 'known-reds.txt'), known)
  if (plant.previous !== undefined)
    yield* fs.writeFileString(path.join(state, 'post-merge.jsonl'), plant.previous.map(row => `${JSON.stringify(row)}\n`).join(''))
  const config = configOf({ fleet, state, mode: plant.mode })
  const store = yield* makeBaseStatusStore({ directory: state })
  yield* store.record({
    sha: tip,
    source: 'main-check',
    complete: true,
    checked: ['*'],
    reds: plant.red,
    diagnostics: [],
    map: Option.some(map),
  })
  const logged: Array<string> = []
  const reverted: Array<string> = []
  const probes: Array<string> = []
  const changed = plant.changed ?? {}
  const redCommits = new Set(plant.redCommits ?? plant.commits.slice(-1))
  const job = yield* makePostMergeJob({
    config,
    readMain: Effect.succeed(tip),
    commits: () => Effect.succeed(plant.commits),
    changedFiles: sha => Effect.succeed(changed[sha] ?? [check]),
    commitTime: () => Effect.succeed(Math.floor(nowMillis / 1000) - 120),
    probe: ({ sha }) => {
      probes.push(sha)
      return Effect.succeed(plant.red.length > 0 && redCommits.has(sha) ? ('red' as const) : ('green' as const))
    },
    revert: ({ culprit }) =>
      Effect.sync(() => {
        reverted.push(culprit)
        return { ok: true as const, commit: 'f'.repeat(40) }
      }),
    log: line => Effect.sync(() => logged.push(line.replace(/^=== \S+ \S+ /u, ''))),
  })
  const incidents = Effect.gen(function* () {
    const text = yield* fs.readFileString(path.join(state, 'post-merge.jsonl')).pipe(Effect.orElseSucceed(() => ''))
    const entries = Array.filter(
      text.split('\n').map(line => line.trim()),
      line => line !== '',
    )

    return Array.flatMap(entries, line => Option.toArray(decodeIncident(line)))
  })

  return { fs, path, fleet, state, config, job, logged, reverted, probes, incidents }
})

describe('post-merge rules', () => {
  it('takes only unit reds from main-check known reds, never the system baseline or a carried red', () => {
    const text = ['main ' + day('d') + ' 2026-12-14 16:00:00', 'checked *', `red ${redId}`, 'red apps/sys.test.ts > system red', ''].join('\n')
    const unit = PostMergeRules.unitReds({ knownReds: text, systemReds: 'apps/sys.test.ts > system red\n' })
    assert.deepStrictEqual(unit, Option.some({ sha: day('d'), complete: true, reds: [redId] }))
    const partial = PostMergeRules.unitReds({
      knownReds: `main ${day('d')} 2026-12-14 16:00:00\nchecked ${check}\nred ${redId}\nred apps/carried.test.ts > carried\n`,
      systemReds: '',
    })
    assert.deepStrictEqual(partial, Option.some({ sha: day('d'), complete: false, reds: [redId] }))
  })

  it('selects only moved checks whose red M1 can scope by dependency, and names why the rest stay pre-merge', () => {
    assert.deepStrictEqual(postMergeFamilies, [{ name: 'generated-map', checks: [check] }])
    const families = [
      { name: 'generated-map', checks: [check] },
      { name: 'global-guard', checks: ['apps/web/test/styles.test.ts'] },
      { name: 'unknown-inputs', checks: ['plugins/x/test/unknown.test.ts'] },
    ]
    const selection = PostMergeRules.selectScoped({
      reds: [redId, 'apps/web/test/styles.test.ts > guard', 'plugins/x/test/unknown.test.ts > unknown', 'apps/not-moved.test.ts > elsewhere'],
      systemReds: [],
      families,
      inputs: new Map([
        [check, [check, 'verification/src/scratch/feature-map.ts']],
        ['apps/web/test/styles.test.ts', ['apps/web/test/styles.test.ts']],
      ]),
      treeGuards: ['apps/web/test/styles.test.ts'],
    })
    assert.deepStrictEqual(selection.selected, [{ file: check, family: 'generated-map', reds: [redId] }])
    assert.deepStrictEqual(
      selection.skipped.map(entry => [entry.file, entry.reason]),
      [
        ['apps/web/test/styles.test.ts', 'global guard: stays pre-merge (M1 cannot scope it)'],
        ['plugins/x/test/unknown.test.ts', 'M1 cannot scope it: no recorded inputs'],
        ['apps/not-moved.test.ts', 'not in the moved-check plan'],
      ],
    )
  })

  it('bisects from the last proven green to the first red commit and never guesses past an unknown record', () => {
    const commits = ['a', 'b', 'c', 'd']
    const seen: Array<string> = []
    const probe =
      (red: ReadonlyArray<string>, unknown: ReadonlyArray<string> = []) =>
      (sha: string) =>
        Effect.sync(() => {
          seen.push(sha)
          if (unknown.includes(sha)) return 'unknown' as const
          return red.includes(sha) ? ('red' as const) : ('green' as const)
        })
    return run(
      Effect.gen(function* () {
        const found = yield* PostMergeRules.firstBad({ commits, probe: probe(['c', 'd']) })
        assert.deepStrictEqual(found, Option.some({ index: 2, sha: 'c', parent: 'b' }))
        assert.isTrue(seen.length <= 4)
        assert.deepStrictEqual(yield* PostMergeRules.firstBad({ commits, probe: probe([]) }), Option.none())
        assert.deepStrictEqual(yield* PostMergeRules.firstBad({ commits, probe: probe(['d'], ['b']) }), Option.none())
      }),
    )
  })

  it('blocks a revert when a later commit touches the culprit files, and names a rotating owner', () => {
    assert.deepStrictEqual(PostMergeRules.revertBlockers({ culprit: 'a', culpritFiles: ['x.ts', 'y.ts'], later: [{ sha: 'b', files: ['x.ts'] }] }), [
      'b touches x.ts',
    ])
    assert.deepStrictEqual(PostMergeRules.revertBlockers({ culprit: 'a', culpritFiles: ['x.ts'], later: [{ sha: 'b', files: ['z.ts'] }] }), [])
    const first = PostMergeRules.owner({ leads: ['lead-a', 'lead-b'], at: nowMillis })
    const next = PostMergeRules.owner({ leads: ['lead-a', 'lead-b'], at: nowMillis + 86_400_000 })
    assert.isTrue(['lead-a', 'lead-b'].includes(first))
    assert.notStrictEqual(first, next)
    assert.strictEqual(PostMergeRules.owner({ leads: [], at: nowMillis }), 'main-check')
  })
})

describe('the shadow post-merge job', () => {
  it.effect('logs what it would revert, records the escaped line with its latencies, and never calls revert', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture({
          mode: 'shadow',
          lastGreen: day('a'),
          commits: [day('b'), day('c'), day('d')],
          red: [redId],
          redCommits: [day('c'), day('d')],
          changed: { [day('c')]: ['verification/src/scratch/feature-map.ts'], [day('d')]: ['other.ts'] },
        })
        yield* t.job.run()
        assert.deepStrictEqual(t.reverted, [])
        assert.strictEqual(t.logged.length, 1)
        assert.include(t.logged[0] ?? '', `post-merge (shadow): would revert ${day('c')} on ${day('d')} for ${check}`)
        assert.include(t.logged[0] ?? '', 'owner lead-')
        const incidents = yield* t.incidents
        assert.strictEqual(incidents.length, 1)
        assert.include(incidents[0], {
          v: 1,
          mode: 'shadow',
          main: day('d'),
          culprit: day('c'),
          parent: day('b'),
          owner: PostMergeRules.owner({ leads: ['lead-a', 'lead-b'], at: nowMillis }),
          escaped: true,
          reverted: false,
          revertCommit: null,
          blocked: null,
          detectionSeconds: 120,
        })
        assert.deepStrictEqual(incidents[0]?.checks, [check])
        assert.deepStrictEqual(incidents[0]?.reds, [redId])
        yield* t.job.run()
        assert.strictEqual((yield* t.incidents).length, 1)
        assert.strictEqual(t.logged.length, 1)
      }),
    ),
  )

  it.effect('holds dispatch and names the owner when a dependent change blocks the revert, never forcing it', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture({
          mode: 'revert',
          lastGreen: day('a'),
          commits: [day('b'), day('c')],
          red: [redId],
          redCommits: [day('b'), day('c')],
          changed: { [day('b')]: ['x.ts'], [day('c')]: ['x.ts'] },
        })
        yield* t.job.run()
        assert.deepStrictEqual(t.reverted, [])
        assert.strictEqual(t.logged.length, 1)
        assert.include(t.logged[0] ?? '', 'post-merge (revert): revert blocked')
        assert.include(t.logged[0] ?? '', `hold dispatch for ${check}`)
        assert.include(t.logged[0] ?? '', 'owner lead-')
        const incident = (yield* t.incidents)[0]
        assert.include(incident, { escaped: true, reverted: false, revertCommit: null })
        assert.include(String(incident?.blocked), `${day('c')} touches x.ts`)
      }),
    ),
  )

  it.effect('reverts the confirmed culprit on the tip in revert mode and records the revert commit and latency', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture({
          mode: 'revert',
          lastGreen: day('a'),
          commits: [day('b'), day('c'), day('d')],
          red: [redId],
          redCommits: [day('c'), day('d')],
          changed: { [day('c')]: ['verification/src/scratch/feature-map.ts'], [day('d')]: ['other.ts'] },
        })
        yield* t.job.run()
        assert.deepStrictEqual(t.reverted, [day('c')])
        assert.include(t.logged[0] ?? '', `post-merge (revert): reverted ${day('c')} on ${day('d')} as ${'f'.repeat(40)}`)
        const incident = (yield* t.incidents)[0]
        assert.include(incident, { escaped: true, reverted: true, revertCommit: 'f'.repeat(40), revertSeconds: 0 })
      }),
    ),
  )

  it.effect('halts a revert past the daily red-tree-minutes cap, names the owner and never calls revert', () =>
    run(
      Effect.gen(function* () {
        const previous: typeof PostMergeIncident.Type = {
          v: 1,
          at: '2026-12-14 15:00:00',
          mode: 'shadow',
          main: day('b'),
          culprit: day('a'),
          parent: day('a'),
          files: ['x.ts'],
          checks: [check],
          reds: [redId],
          family: 'generated-map',
          owner: 'lead-a',
          escaped: true,
          reverted: false,
          revertCommit: null,
          blocked: null,
          detectionSeconds: 1,
          revertSeconds: null,
          revertedAt: null,
        }
        const t = yield* fixture({
          mode: 'revert',
          lastGreen: day('a'),
          commits: [day('b'), day('c'), day('d')],
          red: [redId],
          redCommits: [day('c'), day('d')],
          changed: { [day('c')]: ['x.ts'], [day('d')]: ['other.ts'] },
          previous: [previous],
        })
        yield* t.job.run()
        assert.deepStrictEqual(t.reverted, [])
        assert.include(t.logged[0] ?? '', 'post-merge (revert): HALT')
        assert.include(t.logged[0] ?? '', 'red-tree minutes cap 30 reached')
        assert.include(t.logged[0] ?? '', 'owner lead-')
        assert.include((yield* t.incidents)[1], { escaped: true, reverted: false })
      }),
    ),
  )

  it.effect('changes nothing in off mode and no incident when the red check is not in the moved plan', () =>
    run(
      Effect.gen(function* () {
        const off = yield* fixture({ mode: 'off', lastGreen: day('a'), commits: [day('b')], red: [redId] })
        yield* off.job.run()
        assert.deepStrictEqual([off.logged, off.reverted, yield* off.incidents], [[], [], []])
        const elsewhere = yield* fixture({
          mode: 'shadow',
          lastGreen: day('a'),
          commits: [day('b')],
          red: ['apps/elsewhere.test.ts > not moved'],
        })
        yield* elsewhere.job.run()
        assert.deepStrictEqual([elsewhere.logged, elsewhere.reverted, yield* elsewhere.incidents], [[], [], []])
      }),
    ),
  )
})
