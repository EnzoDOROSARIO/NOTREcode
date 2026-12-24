import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { LanderSelection } from '../src/lander-selection.ts'
import { callLander } from './call-program.ts'

/**
 * What the lander's unit gate runs and says (one-landing-path P16, `unit_tests` in land-git.sh): the selector's answer
 * read once, the tree guards added when the gated tree's selector did not, a re-gate's own failing unit files, the note
 * the verdict carries, the shard estimate and the cache's hit count.
 */

const selected = {
  _tag: 'Selected',
  files: ['b.test.ts', 'a.test.ts'],
  recorded: 2,
  unrecorded: [],
  added: ['path-readers'],
  bounded: { reason: 'added', paths: ['x.ts', 'y.ts', 'z.ts'] },
  deferred: { files: ['c.test.ts', 'd.test.ts'], seconds: 120, slow: ['s1.test.ts', 's2.test.ts', 's3.test.ts', 's4.test.ts'], budgetSeconds: 900 },
  fallbacks: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'],
}

describe('LanderSelection', () => {
  it('reads a selection once: Selected, Full, or nothing for an answer it cannot decode', () => {
    assert.strictEqual(LanderSelection.decode(JSON.stringify(selected))._tag, 'Some')
    assert.strictEqual(
      LanderSelection.reason(LanderSelection.decode(JSON.stringify({ _tag: 'Full', reason: 'toolchain', paths: ['a', 'b', 'c', 'd'] }))),
      'toolchain a,b,c',
    )
    assert.strictEqual(LanderSelection.reason(LanderSelection.decode('not json')), 'selector-failed ')
  })

  it('runs the selection, the guards the selector did not add and a re-gate unit file, once each and sorted', () => {
    assert.deepStrictEqual(
      LanderSelection.files({
        files: selected.files,
        added: selected.added,
        treeGuards: ['g.test.ts', 'a.test.ts'],
        regate: ['r.test.ts', 'r.system.test.ts'],
      }),
      ['a.test.ts', 'b.test.ts', 'g.test.ts', 'r.test.ts'],
    )
    assert.deepStrictEqual(LanderSelection.files({ files: ['a.test.ts'], added: ['tree-guards'], treeGuards: ['g.test.ts'], regate: [] }), ['a.test.ts'])
  })

  it('lists the direct tests a gate runs, nearest first, and says in words when some did not run', () => {
    assert.deepStrictEqual(
      LanderSelection.direct({ files: ['a.test.ts', 'b.test.ts', 'c.test.ts'], close: { 'a.test.ts': 2, 'c.test.ts': 1, 'left.test.ts': 1 } }),
      ['c.test.ts', 'a.test.ts'],
    )
    assert.deepStrictEqual(LanderSelection.direct({ files: ['a.test.ts'] }), [])
    assert.strictEqual(LanderSelection.directNote({ count: 9, unrun: [] }), '')
    assert.strictEqual(
      LanderSelection.directNote({ count: 9, unrun: ['1.test.ts', '2.test.ts', '3.test.ts', '4.test.ts'] }),
      'NOT every related test ran: 4 of 9 test files that import a changed file, or a file that imports one, or call an operation the change joins or leaves, or failed an earlier gate, did not (1.test.ts, 2.test.ts, 3.test.ts and 1 more in direct.unrun)',
    )
  })

  it('names a direct test that did not run with its known link, joined operations first', () => {
    assert.strictEqual(
      LanderSelection.directNote({
        count: 2,
        unrun: ['a.test.ts', 'b.test.ts'],
        why: { 'a.test.ts': ['imports x.ts'], 'b.test.ts': ['imports x.ts', 'joins shell.run'] },
      }),
      'NOT every related test ran: 2 of 2 test files that import a changed file, or a file that imports one, or call an operation the change joins or leaves, or failed an earlier gate, did not (b.test.ts joins shell.run, a.test.ts)',
    )
  })

  it('runs a file that failed an earlier gate before the direct tests, and names it first when it did not run', () => {
    const failed = new Set(['far.test.ts', 'not-selected.test.ts'])
    assert.deepStrictEqual(LanderSelection.direct({ files: ['a.test.ts', 'far.test.ts', 'other.test.ts'], close: { 'a.test.ts': 1 }, failed }), [
      'far.test.ts',
      'a.test.ts',
    ])
    assert.match(
      LanderSelection.directNote({
        count: 2,
        unrun: ['a.test.ts', 'far.test.ts'],
        why: { 'a.test.ts': ['joins shell.run'], 'far.test.ts': ['imports x.ts'] },
        failed,
      }),
      /did not \(far\.test\.ts failed an earlier gate, a\.test\.ts joins shell\.run\)$/u,
    )
  })

  it('names the files left out for time that more than an import ties to the change, and counts those that share a text', () => {
    const why = {
      'i.test.ts': ['imports x.ts'],
      'm.test.ts': ['marks plans/x.md'],
      's.test.ts': ["spells ' has a '"],
      't.test.ts': ['imports x.ts', 'traced x.json'],
    }
    const linked = LanderSelection.linked({ unrun: ['i.test.ts', 'm.test.ts', 's.test.ts', 't.test.ts', 'gone.test.ts'], why })
    assert.deepStrictEqual(linked, {
      files: [
        { file: 't.test.ts', reason: 'traced x.json' },
        { file: 'm.test.ts', reason: 'marks plans/x.md' },
      ],
      textOnly: 1,
    })
    assert.strictEqual(
      LanderSelection.linkedNote(linked),
      'of them 2 with a known link to this change (t.test.ts traced x.json, m.test.ts marks plans/x.md), 1 that only share a text with it',
    )
    assert.strictEqual(LanderSelection.linkedNote({ files: [], textOnly: 0 }), '')
    assert.deepStrictEqual(LanderSelection.linked({ unrun: ['a.test.ts'] }), { files: [], textOnly: 0 })
  })

  it('notes how many deferred files the budget had room for', () => {
    assert.strictEqual(
      LanderSelection.note({
        count: 4,
        fileMax: '90',
        deferred: { files: ['c.test.ts', 'd.test.ts'], seconds: 12, slow: [], budgetSeconds: 900, refill: ['c.test.ts'] },
      }),
      'selected 4 (record); deferred 2 (12s recorded) over the 900s budget, 1 of them left out with room to spare (test_refill)',
    )
  })

  it('notes what ran and why, what was deferred and the fallbacks', () => {
    assert.strictEqual(
      LanderSelection.note({
        count: 4,
        added: selected.added,
        bounded: selected.bounded,
        deferred: selected.deferred,
        fallbacks: selected.fallbacks,
        fileMax: '90',
      }),
      'selected 4 (bounded added x.ts,y.ts+path-readers); deferred 2 (120s recorded) over the 900s budget; slow over 90s, not run: s1.test.ts,s2.test.ts,s3.test.ts; fallback: f1,f2,f3,f4,f5',
    )
    assert.strictEqual(LanderSelection.note({ count: 1, fileMax: '90' }), 'selected 1 (record)')
    assert.strictEqual(
      LanderSelection.note({ count: 1, fileMax: '90', unrelated: { files: ['boots.test.ts'], seconds: 7 } }),
      'selected 1 (record); not related 1 (7s recorded): they read nothing that moved',
    )
  })

  it('estimates the shard work from recorded durations, 3 s for a file with none, and 2 s to start each file', () => {
    assert.strictEqual(LanderSelection.work({ durations: new Map([['a.test.ts', 9000]]), files: ['a.test.ts', 'new.test.ts'], speed: 2 }), 8)
  })

  it('prices a selection of many short files over the 60 s limit, as the gate of seq 3284 ran', () => {
    // 535 files with 620 recorded seconds: 49 s without the start of each file, so it stayed on one host for over 200 s.
    const files = Array.from({ length: 535 }, (_, index) => `f${String(index)}.test.ts`)
    assert.strictEqual(LanderSelection.work({ durations: new Map(files.map(file => [file, 620_000 / 535])), files, speed: 12.7 }), 133)
  })

  it('counts the direct tests that need a run and what they cost this host, a start each included', () => {
    const direct = ['a.test.ts', 'new.test.ts', 'cached.test.ts']
    assert.deepStrictEqual(
      LanderSelection.directWork({
        durations: new Map([['a.test.ts', 9000]]),
        direct,
        files: ['a.test.ts', 'new.test.ts', 'far.test.ts'],
        speed: 2,
      }),
      { count: 2, seconds: 8 },
    )
  })

  it('reads the cache plan hits and the vitest file list', () => {
    assert.strictEqual(LanderSelection.cacheHits('{"hits":1}\n{"hits":7}\n'), 7)
    assert.strictEqual(LanderSelection.cacheHits('broken'), 0)
    assert.deepStrictEqual(LanderSelection.listedFiles({ json: '[{"file":"/w/a.test.ts"},{"file":"b.test.ts"}]', root: '/w' }), ['a.test.ts', 'b.test.ts'])
    assert.deepStrictEqual(LanderSelection.listedFiles({ json: 'nope', root: '/w' }), [])
  })

  it.effect('lists the files of a worktree reached through a link by their place in it: vitest answers real paths', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const work = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      yield* fs.makeDirectory(`${work}/real`)
      yield* fs.symlink(`${work}/real`, `${work}/link`)
      yield* fs.writeFileString(`${work}/list.json`, JSON.stringify([{ file: `${work}/real/a.test.ts` }]))
      const { stdout, code } = yield* callLander(['listed-files', `${work}/list.json`, `${work}/link`])
      assert.deepStrictEqual({ stdout, code }, { stdout: 'a.test.ts\n', code: 0 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a file that failed an earlier gate is waited for and named, also when the budget left it out', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lander-failed-' })
      const write = (name: string, text: string) => fs.writeFileString(path.join(gates, name), text)
      yield* write(
        'select.json',
        JSON.stringify({
          _tag: 'Selected',
          files: ['direct.test.ts', 'failed.test.ts', 'weak.test.ts'],
          deferred: { files: ['late.test.ts', 'other.test.ts'], seconds: 9, slow: [], budgetSeconds: 900 },
          close: { 'direct.test.ts': 1 },
          direct: { count: 1, left: [] },
          why: { 'failed.test.ts': ['marks x.md'], 'late.test.ts': ['marks x.md'], 'weak.test.ts': ['marks x.md'] },
        }),
      )
      yield* write('guards.txt', '')
      yield* write('red-before.files', 'failed.test.ts\nlate.test.ts\n')
      yield* callLander(['select-files', gates, '90', path.join(gates, 'guards.txt')])
      assert.strictEqual(yield* fs.readFileString(path.join(gates, 'direct.files')), 'failed.test.ts\ndirect.test.ts\n')
      assert.strictEqual(yield* fs.readFileString(path.join(gates, 'failed.files')), 'failed.test.ts\n')

      yield* write('extra.files', 'failed.test.ts\ndirect.test.ts\nweak.test.ts\n')
      yield* write('rest.log', ' ✓ direct.test.ts (1 test) 3ms\n')
      const log = path.join(gates, 'rest.log')
      assert.strictEqual((yield* callLander(['direct-waiting', gates, log])).stdout, 'failed.test.ts\n')
      assert.include((yield* callLander(['direct-note', gates, log])).stdout, 'NOT every related test ran: 2 of 3 test files')
      assert.strictEqual(yield* fs.readFileString(path.join(gates, 'direct.unrun')), 'failed.test.ts\nlate.test.ts\n')
      yield* callLander(['linked-note', gates, log])
      assert.strictEqual(yield* fs.readFileString(path.join(gates, 'linked.unrun')), 'weak.test.ts\tmarks x.md\n')
      assert.strictEqual(
        yield* fs.readFileString(path.join(gates, 'unrun.files')),
        'failed.test.ts\tmarks x.md\nweak.test.ts\tmarks x.md\nlate.test.ts\tmarks x.md\nother.test.ts\n',
      )
      yield* write('select.json', JSON.stringify({ _tag: 'Full', reason: 'lockfile' }))
      yield* write('deferred.full', 'big.test.ts 80\n')
      yield* callLander(['linked-note', gates])
      assert.strictEqual(yield* fs.readFileString(path.join(gates, 'unrun.files')), 'big.test.ts\n')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('answers land-git.sh from the command line: select-files writes the note, select-reason names a refusal', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lander-selection-' })
      const lander = (args: ReadonlyArray<string>) => Effect.map(callLander(args, { cwd: work }), ({ stdout, code }) => ({ stdout, code }))
      yield* fs.makeDirectory(path.join(work, 'gates'))
      yield* fs.writeFileString(path.join(work, 'guards.txt'), 'g.test.ts\nmissing.test.ts\n')
      yield* fs.writeFileString(path.join(work, 'g.test.ts'), '')
      yield* fs.writeFileString(path.join(work, 'r.test.ts'), '')
      yield* fs.writeFileString(
        path.join(work, 'gates', 'select.json'),
        JSON.stringify({ _tag: 'Selected', files: ['a.test.ts'], recorded: 1, unrecorded: [] }),
      )

      assert.deepStrictEqual(yield* lander(['select-files', 'gates', '90', 'guards.txt', 'r.test.ts', 'gone.test.ts']), {
        stdout: 'a.test.ts\ng.test.ts\nr.test.ts\n',
        code: 0,
      })
      assert.strictEqual(yield* fs.readFileString(path.join(work, 'gates', 'select.note')), 'selected 3 (record)\n')
      yield* fs.writeFileString(path.join(work, 'gates', 'select.json'), JSON.stringify({ _tag: 'Full', reason: 'no-record', paths: [] }))
      assert.deepStrictEqual(yield* lander(['select-files', 'gates', '90', 'guards.txt']), { stdout: '', code: 1 })
      assert.deepStrictEqual(yield* lander(['select-reason', 'gates']), { stdout: 'no-record \n', code: 0 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
