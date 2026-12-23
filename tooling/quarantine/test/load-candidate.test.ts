import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runProgram } from '../../vitest/run-program.ts'
import {
  evaluate,
  program,
  thresholds,
  type LoadIdentity,
  type LoadProblem,
  type LoadReceipt,
  type LoadResult,
  type LoadSample,
  type LoadTrial,
  type LoadVerdict,
} from '../load-candidate.ts'

/**
 * The evaluator is evidence arithmetic, never a measurement: every receipt below is hand-written data, so a threshold
 * edge case stays the same number on every machine and no trial here waits on a real load average.
 *
 * What it must not do is as important as what it must: a single green rerun, a trial from another revision or host, a
 * missing or skipped result, a timeout at idle, an unrelated failure, an unavailable sample or a load outside the band
 * are all correlations that name nothing, so none of them may become a load-only quarantine proposal.
 */

const reviewed = '8d728f5c65590965891c071f3d399f440282c0ee'

const identity = (change: Partial<LoadIdentity> = {}): LoadIdentity => ({
  commit: reviewed,
  host: 'vibe-linux',
  vitest: '4.1.0',
  project: 'unit',
  file: 'plugins/pools/test/idle.test.ts',
  name: 'answers while the machine is loaded',
  argv: ['vitest', 'run', '--project', 'unit', 'plugins/pools/test/idle.test.ts'],
  workers: 6,
  ...change,
})

/** A whole minute after midnight UTC, so a trial's two samples land in the order a runner takes them. */
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute, 0, 0))

const sample = (load: number | null, result: LoadResult, sampledAt: Date, otherFailures: ReadonlyArray<string> = []): LoadSample => ({
  before: { load, sampledAt },
  result,
  otherFailures,
})

/** One paired trial: the loaded run first, then the same test on an idle host. */
const trial = (
  index: number,
  change: {
    readonly loaded?: Partial<{ load: number | null; result: LoadResult; otherFailures: ReadonlyArray<string>; sampledAt: Date }>
    readonly idle?: Partial<{ load: number | null; result: LoadResult; otherFailures: ReadonlyArray<string>; sampledAt: Date }>
    readonly identity?: LoadIdentity
  } = {},
): LoadTrial => ({
  identity: change.identity ?? identity(),
  loaded: sample(
    change.loaded?.load === undefined ? 2.4 : change.loaded.load,
    change.loaded?.result ?? 'test-timeout',
    change.loaded?.sampledAt ?? at(index * 2),
    change.loaded?.otherFailures ?? [],
  ),
  idle: sample(
    change.idle?.load === undefined ? 0.3 : change.idle.load,
    change.idle?.result ?? 'pass',
    change.idle?.sampledAt ?? at(index * 2 + 1),
    change.idle?.otherFailures ?? [],
  ),
})

const receipt = (trials: ReadonlyArray<LoadTrial>, change: Partial<LoadIdentity> = {}): LoadReceipt => ({ identity: identity(change), trials })

/** A receipt whose trials all carry its own identity, so only the subject's own rules can fire. */
const pool = (change: Partial<LoadIdentity>): LoadReceipt => ({
  identity: identity(change),
  trials: [trial(0, { identity: identity(change) }), trial(1, { identity: identity(change) }), trial(2, { identity: identity(change) })],
})

const rules = (verdict: LoadVerdict) => verdict.reasons.map((problem: LoadProblem) => problem.rule)

describe('load-only quarantine evidence', () => {
  it('accepts three paired trials that time out under load and pass at idle', () => {
    const verdict = evaluate(receipt([trial(0), trial(1), trial(2)]))
    assert.deepStrictEqual(verdict.reasons, [])
    assert.isTrue(verdict.candidate)
    assert.strictEqual(verdict.subject, 'plugins/pools/test/idle.test.ts > answers while the machine is loaded')
    assert.strictEqual(verdict.trials, 3)
    assert.strictEqual(verdict.loadedTimeouts, 3)
    // The thresholds it judged by travel with the verdict, so a reader never has to guess which numbers applied.
    assert.deepStrictEqual(verdict.thresholds, thresholds)
  })

  it('rejects a single green rerun: one trial is evidence of nothing', () => {
    const verdict = evaluate(receipt([trial(0, { loaded: { result: 'pass' } })]))
    assert.isFalse(verdict.candidate)
    assert.include(rules(verdict), 'trials')
  })

  it('rejects a trial measured on another revision, host, toolchain or argument list', () => {
    const another = (change: Partial<LoadIdentity>) => receipt([trial(0), trial(1, { identity: identity(change) }), trial(2)])
    assert.deepStrictEqual(rules(evaluate(another({ commit: 'f336e0878' }))), ['identity'])
    assert.deepStrictEqual(rules(evaluate(another({ host: 'mac-studio' }))), ['identity'])
    assert.deepStrictEqual(rules(evaluate(another({ vitest: '3.2.4' }))), ['identity'])
    assert.deepStrictEqual(rules(evaluate(another({ workers: 1 }))), ['identity'])
    assert.deepStrictEqual(rules(evaluate(another({ argv: ['vitest', 'run', 'plugins/pools/test/idle.test.ts'] }))), ['identity'])
    assert.deepStrictEqual(rules(evaluate(another({ project: 'system' }))), ['identity'])
  })

  it('rejects a receipt whose subject names no reviewed test', () => {
    for (const change of [
      { commit: 'main' },
      { host: ' ' },
      { vitest: '' },
      { project: '' },
      { file: 'plugins/pools/src/idle.ts' },
      { name: ' ' },
      { argv: [] },
      { workers: 0 },
    ]) {
      assert.deepStrictEqual(rules(evaluate(pool(change))), ['identity'], JSON.stringify(change))
    }
  })

  it('rejects a missing or skipped result, and a failure that is not the timeout', () => {
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { loaded: { result: 'missing' } }), trial(2)]))), ['result'])
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { loaded: { result: 'other' } }), trial(2)]))), ['result'])
  })

  it('rejects a test that did not pass at idle, including a low-pressure timeout', () => {
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { idle: { result: 'test-timeout' } }), trial(2)]))), ['result'])
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { idle: { result: 'missing' } }), trial(2)]))), ['result'])
  })

  it('rejects a trial that also broke something else', () => {
    assert.deepStrictEqual(
      rules(evaluate(receipt([trial(0), trial(1, { idle: { otherFailures: ['plugins/pools/test/other.test.ts > leases'] } }), trial(2)]))),
      ['other-failure'],
    )
  })

  it('rejects a load outside the band it was run under, and never counts its timeout', () => {
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0, { loaded: { load: 1 } }), trial(1), trial(2)]))), ['load'])
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { idle: { load: 1.2 } }), trial(2)]))), ['load'])
    // A loaded sample under the floor is neither the experiment nor a candidate: the run proves nothing about pressure.
    const under = evaluate(receipt([trial(0, { loaded: { load: 1.4999 } }), trial(1), trial(2)]))
    assert.deepStrictEqual(rules(under), ['load'])
    assert.strictEqual(under.loadedTimeouts, 2)
  })

  it('takes the band edges literally: 1.5 under load and 0.75 at idle are inside it', () => {
    const onEdge = receipt([trial(0, { loaded: { load: 1.5 }, idle: { load: 0.75 } }), trial(1), trial(2)])
    assert.deepStrictEqual(rules(evaluate(onEdge)), [])
    const aboveEdge = receipt([trial(0), trial(1), trial(2, { idle: { load: 0.7501 } })])
    assert.deepStrictEqual(rules(evaluate(aboveEdge)), ['load'])
  })

  it('needs the timeout in two of the three loaded trials, not one', () => {
    assert.isTrue(evaluate(receipt([trial(0), trial(1), trial(2, { loaded: { result: 'pass' } })])).candidate)
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { loaded: { result: 'pass' } }), trial(2, { loaded: { result: 'pass' } })]))), ['result'])
  })

  it('rejects an unavailable sample and a sample that is not later than the one before it', () => {
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { idle: { load: null } }), trial(2)]))), ['sample'])
    // Three copies of one run are one trial: the second pair has to be measured after the first.
    assert.deepStrictEqual(rules(evaluate(receipt([trial(0), trial(1, { loaded: { sampledAt: at(0) } }), trial(2)]))), ['sample'])
  })

  it('names every reason it found instead of stopping at the first', () => {
    const both = evaluate(receipt([trial(0), trial(1, { loaded: { load: 0.2, result: 'other' } }), trial(2, { idle: { result: 'other' } })]))
    assert.isFalse(both.candidate)
    assert.deepStrictEqual(rules(both), ['load', 'result', 'result'])
    for (const problem of both.reasons) assert.notStrictEqual(problem.detail.trim(), '', 'a reason without a detail tells a reader nothing')
  })
})

/**
 * The command as a person runs it, in this process but for one start by path, a receipt written to a directory of its own. Nothing here measures
 * this machine, and the directory listing after a run proves the tool only ever reads.
 */

const entry = new URL('../load-candidate.ts', import.meta.url).pathname

const run = (args: ReadonlyArray<string>) => Effect.map(runProgram(program, { args }), ({ code, stdout, stderr }) => ({ code, output: `${stdout}${stderr}` }))

const start = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(globalThis.process.execPath, [entry, ...args], { stdin: 'ignore' }))
      const [code, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))], { concurrency: 'unbounded' })

      return { code: Number(code), output }
    }),
  )

/** A receipt on disk, removed when the test's scope closes: the child gets a path and the test gets the leftovers. */
const written = (text: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectory({ prefix: 'notrecode-load-candidate-' })
      const file = path.join(directory, 'receipt.json')
      yield* fs.writeFileString(file, text)

      return { directory, file }
    }),
    removed =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(removed.directory, { recursive: true })
      }).pipe(Effect.ignore),
  )

const valid = JSON.stringify(receipt([trial(0), trial(1), trial(2)]))

describe('load-candidate command', () => {
  it.effect('prints the candidate and the thresholds it applied, and writes nothing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const file = yield* written(valid)
        const result = yield* run([file.file])
        assert.strictEqual(result.code, 0, result.output)
        assert.include(result.output, 'candidate: yes')
        assert.include(result.output, 'plugins/pools/test/idle.test.ts > answers while the machine is loaded')
        assert.include(result.output, '1.5')
        assert.include(result.output, '0.75')
        assert.deepStrictEqual(yield* fs.readDirectory(file.directory), ['receipt.json'])
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('prints every reason a receipt is not a candidate, and says a person still adds the entry', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* written(JSON.stringify(receipt([trial(0, { loaded: { result: 'pass' } })])))
        const result = yield* run([file.file])
        assert.strictEqual(result.code, 0, result.output)
        assert.include(result.output, 'candidate: no')
        assert.include(result.output, 'trials')
        assert.include(result.output, 'tooling/quarantine/quarantine.json')
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('exits nonzero for JSON that is not a receipt', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const broken = yield* written('{"identity":')
        const rejected = yield* written(JSON.stringify({ ...receipt([trial(0), trial(1), trial(2)]), trials: [{ result: 'green' }] }))
        for (const file of [broken.file, rejected.file]) {
          const result = yield* run([file])
          assert.strictEqual(result.code, 1, result.output)
          assert.include(result.output, 'not a load-evidence receipt')
          assert.include(result.output, 'load-candidate')
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('names the file that is missing from the argument list', () =>
    Effect.gen(function* () {
      const absent = yield* run(['/nonexistent/receipt.json'])
      assert.strictEqual(absent.code, 1, absent.output)
      assert.include(absent.output, '/nonexistent/receipt.json')
      const bare = yield* start([])
      assert.strictEqual(bare.code, 2, bare.output)
      assert.include(bare.output, 'node tooling/quarantine/load-candidate.ts <receipt.json>')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
