import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { Base64Url } from 'effect/encoding'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { joins, parseReport, parseStatus, planParts, verdictOf } from '../detached.ts'

const status = (id: string, room: number, lines: ReadonlyArray<string> = []) =>
  parseStatus(id, ['cores 10', `room ${String(room)}`, 'free-disk-mb 9000', 'min-disk-mb 3000', 'queued 0', ...lines].join('\n'))

const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts']
const times = ['ms 30000 a.test.ts', 'ms 20000 b.test.ts', 'ms 15000 c.test.ts', 'ms 5000 d.test.ts']

const done = (file: string, state = 'passed') =>
  `@@notre-file ${JSON.stringify({ file, state, at: 5, ms: 1, passed: state === 'passed' ? 2 : 1, failed: state === 'failed' ? 1 : 0, reds: state === 'failed' ? ['breaks'] : [] })}`
const report = (host: string, lines: ReadonlyArray<string>) => parseReport(host, lines.join('\n'))

describe('the plan of a detached run', () => {
  it('gives every file to exactly one host, and the longest file does not wait behind another', () => {
    const parts = planParts({ files, hosts: [status('one', 2, times), status('two', 2, times)] })
    assert.deepStrictEqual(parts.flatMap(part => part.files).sort(), files)
    assert.deepStrictEqual(
      parts.map(part => part.files[0]),
      ['a.test.ts', 'b.test.ts'],
    )
  })

  it('keeps a short run on one worker, and gives work to a host without room only when there is no other', () => {
    assert.deepStrictEqual(
      planParts({ files: ['new.test.ts'], hosts: [status('busy', 0), status('free', 3)] }).map(part => [part.workerId, part.workers]),
      [['free', 1]],
    )
    assert.strictEqual(planParts({ files, hosts: [status('busy', 0, times)] }).flatMap(part => part.files).length, 4)
  })

  it('reads a host under its free-disk floor as full', () => {
    assert.isTrue(parseStatus('one', 'free-disk-mb 900\nmin-disk-mb 3000').diskFull)
    assert.isFalse(status('one', 1).diskFull)
  })
})

describe('joining the run the hosts already hold', () => {
  const part = (host: string, count: number, lines: ReadonlyArray<string> = ['known done', 'joinable yes']) =>
    status(host, 1, [...lines, 'known-attempt 1', `known-files ${String(count)}`])

  it('takes a whole run that ended with every file reported, or is still on its way', () => {
    assert.isTrue(joins({ hosts: [part('one', 2), part('two', 2)], files: 4, fresh: false }))
    assert.isTrue(joins({ hosts: [part('one', 4, ['known running', 'joinable yes']), status('two', 1)], files: 4, fresh: false }))
  })

  it('replaces a run that can give no whole answer: a dead part, a lost part, parts of two attempts', () => {
    assert.isFalse(joins({ hosts: [part('one', 2), part('two', 2, ['known done'])], files: 4, fresh: false }))
    assert.isFalse(joins({ hosts: [part('one', 2), status('two', 1)], files: 4, fresh: false }))
    assert.isFalse(
      joins({ hosts: [part('one', 2), status('two', 1, ['known done', 'joinable yes', 'known-attempt 0', 'known-files 2'])], files: 4, fresh: false }),
    )
    assert.isFalse(joins({ hosts: [status('one', 1)], files: 1, fresh: false }))
  })

  it('repeats an ended run when asked for a fresh one, and never one that still runs', () => {
    assert.isFalse(joins({ hosts: [part('one', 4)], files: 4, fresh: true }))
    assert.isTrue(joins({ hosts: [part('one', 4, ['known queued', 'joinable yes'])], files: 4, fresh: true }))
  })

  it('names the tool a host lacks', () => {
    assert.strictEqual(status('one', 1, ['lacks flock']).lacks, 'flock')
  })
})

describe('the verdict of a detached run', () => {
  const green = report('one', ['state done', 'rc 0', 'whole 2', 'want a.test.ts', done('a.test.ts')])
  const other = report('two', ['state done', 'rc 0', 'whole 2', 'want b.test.ts', done('b.test.ts')])

  it('is green when every host ended with 0 and every file reported', () => {
    assert.include(verdictOf([green, other]), { _tag: 'Green', files: 2, tests: 4, unheard: 0 })
  })

  it('is not green while a host that holds a part does not answer', () => {
    assert.include(verdictOf([green]), { _tag: 'Incomplete', unheard: 1 })
  })

  it('is not green when a file never finished, when a run ended badly, or while one still runs', () => {
    const cut = report('two', ['state done', 'rc 0', 'whole 2', 'want b.test.ts', '@@notre-file {"file":"b.test.ts","state":"started","at":1}'])
    assert.deepStrictEqual(verdictOf([green, cut]).missing, ['b.test.ts'])
    assert.strictEqual(verdictOf([green, cut])._tag, 'Incomplete')
    assert.strictEqual(verdictOf([green, { ...other, exitCode: 1 }])._tag, 'Red')
    assert.strictEqual(verdictOf([green, { ...other, state: 'running' }])._tag, 'Waiting')
    assert.strictEqual(verdictOf([])._tag, 'Unknown')
  })

  it('reads only the newest attempt, so a part a returning host kept does not speak for the run that replaced it', () => {
    const stale = report('two', ['state done', 'rc 143', 'whole 1', 'attempt 0', 'want a.test.ts'])
    const newest = report('one', ['state done', 'rc 0', 'whole 1', 'attempt 1', 'want a.test.ts', done('a.test.ts')])
    assert.include(verdictOf([stale, newest]), { _tag: 'Green', files: 1, unheard: 0 })
  })

  it('counts a file two hosts hold once, so it cannot stand in for one nobody holds', () => {
    const twice = report('two', ['state done', 'rc 0', 'whole 2', 'want a.test.ts', done('a.test.ts')])
    assert.include(verdictOf([green, twice]), { _tag: 'Incomplete', unheard: 1 })
  })

  it('keeps what a narrowed run left out, and reads a run without a note as whole', () => {
    assert.strictEqual(report('one', ['state done', `note ${Base64Url.encode('Narrowed: 1 file')}`]).note, 'Narrowed: 1 file')
    assert.strictEqual(report('one', ['state done', 'note -']).note, '')
    assert.strictEqual(green.note, '')
  })

  it('names each red test', () => {
    const red = report('two', ['state done', 'rc 1', 'whole 2', 'want b.test.ts', done('b.test.ts', 'failed'), '@@log', 'AssertionError'])
    assert.deepStrictEqual(verdictOf([green, red]).reds, ['b.test.ts > breaks'])
    assert.deepStrictEqual(red.log, ['AssertionError'])
  })
})

/** The stub's parts and their checks: about 40 client and host processes, too many for one row on a loaded host. */
const parts = { verdict: 12, queue: 6, gate: 3, hosts: 9, verbs: 8, preflight: 5, record: 5, nightly: 3 }

describe.concurrent('the detached client and its host script', () => {
  // `queue` has a real `stop` and a real time limit: each gives a run 2 s to end by itself.
  for (const [part, checks] of Object.entries(parts)) {
    it.effect(
      `${part}: ${String(checks)} checks of the stub`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const handle = yield* spawner.spawn(
              ChildProcess.make('bash', [new URL('./detached-stub.sh', import.meta.url).pathname, part], {
                stdin: 'ignore',
                stdout: 'pipe',
                stderr: 'pipe',
                extendEnv: true,
              }),
            )
            const [code, stdout, stderr] = yield* Effect.all(
              [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
              { concurrency: 'unbounded' },
            )
            assert.strictEqual(Number(code), 0, `${stdout}\n${stderr}`)
            assert.include(stdout, `pass=${String(checks)} fail=0`)
          }),
        ).pipe(Effect.provide(NodeServices.layer)),
      90_000,
    )
  }
})
