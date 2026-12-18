import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LanderStaticShadow } from '../src/lander-static-shadow.ts'

/**
 * M3's static shadow in the lander (one-landing-path P16, `static_shadow` in land-git.sh): every static step the gate
 * ran red, and the host did not kill, is asked for the comparison's answer, which is logged beside the gate's own and
 * never changes it.
 */

const lander = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const main = path.join(import.meta.dirname, '..', 'src', 'lander-main.ts')
    const child = yield* spawner.spawn(ChildProcess.make('node', [main, ...args], { stdin: 'ignore' }))
    const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode], { concurrency: 'unbounded' })

    return { stdout, code }
  })

describe('LanderStaticShadow', () => {
  it('asks only the static steps the gate ran red and the host did not kill', () => {
    assert.deepStrictEqual(
      LanderStaticShadow.steps([
        { step: 'typecheck', rc: '1', killed: false },
        { step: 'lint', rc: '0', killed: false },
        { step: 'fmt', rc: '1', killed: true },
        { step: 'regen', rc: undefined, killed: false },
      ]),
      ['typecheck', 'regen'],
    )
  })

  it('keeps the answer’s first line for the note and the whole answer for the day’s log', () => {
    const answer = `static-diff lint: pass — 0 new, 1 resolved, 0 same${'x'.repeat(200)}\nmore\n`
    const record = LanderStaticShadow.record({ step: 'lint', rc: 0, output: answer, time: '2026-12-18 12:00:00' })
    assert.strictEqual(record.line, answer.split('\n')[0]?.slice(0, 140))
    assert.strictEqual(record.shadowLog, `== lint\n${answer}`)
    assert.strictEqual(record.note, `2026-12-18 12:00:00 m3 ${record.line} rc=0\n`)
    assert.deepStrictEqual(LanderStaticShadow.record({ step: 'fmt', rc: 2, output: '', time: 't' }), { line: '', shadowLog: '== fmt\n', note: '' })
  })

  it.effect('answers land-git.sh from the command line: static-shadow-steps and static-shadow-record', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lander-shadow-' })
      const file = (name: string) => path.join(root, name)
      yield* fs.writeFileString(file('typecheck.rc'), '1\n')
      yield* fs.writeFileString(file('lint.rc'), '0\n')
      yield* fs.writeFileString(file('fmt.rc'), '1\n')
      yield* fs.writeFileString(file('fmt.killed'), '')
      yield* fs.writeFileString(file('map.rc'), '1\n')
      yield* fs.writeFileString(file('regen.rc'), '0\n')
      yield* fs.writeFileString(file('features.rc'), '0\n')
      assert.deepStrictEqual(yield* lander(['static-shadow-steps', root]), { stdout: 'typecheck\nmap\n', code: 0 })

      yield* fs.writeFileString(file('select.note'), 'before\n')
      yield* fs.writeFileString(file('typecheck.m3.log'), 'static-diff typecheck: unknown — no base-status record\n')
      assert.deepStrictEqual(yield* lander(['static-shadow-record', 'typecheck', '3', root, '2026-12-18 12:00:00']), { stdout: '', code: 0 })
      assert.strictEqual(yield* fs.readFileString(file('typecheck.m3.rc')), '3\n')
      assert.strictEqual(yield* fs.readFileString(file('typecheck.m3')), 'static-diff typecheck: unknown — no base-status record\n')
      assert.strictEqual(yield* fs.readFileString(file('static-shadow.log')), '== typecheck\nstatic-diff typecheck: unknown — no base-status record\n')
      assert.strictEqual(
        yield* fs.readFileString(file('select.note')),
        'before\n2026-12-18 12:00:00 m3 static-diff typecheck: unknown — no base-status record rc=3\n',
      )

      yield* fs.writeFileString(file('map.m3.log'), '')
      assert.deepStrictEqual(yield* lander(['static-shadow-record', 'map', '2', root, '2026-12-18 12:00:01']), { stdout: '', code: 0 })
      assert.isFalse(yield* fs.exists(file('map.m3')))
      assert.strictEqual(yield* fs.readFileString(file('static-shadow.log')), '== typecheck\nstatic-diff typecheck: unknown — no base-status record\n== map\n')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
