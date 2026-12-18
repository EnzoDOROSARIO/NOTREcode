import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LanderKnownReds } from '../src/lander-known-reds.ts'

/**
 * The lander's known reds (one-landing-path P16, `kr_drop_passed` and `kr_reds` in land-git.sh): failing unit test ids
 * at main's tip, so a refusal says "already red on main" or "new". A row whose file ran without that test failing is
 * green now and goes; a row whose file was deleted is not carried into a new main's list.
 */

const knownReds = [
  'main 1111111 2026-12-18 09:00:00',
  'checked tooling/a/test/a.test.ts',
  'red tooling/a/test/a.test.ts > a > still red',
  'red tooling/a/test/a.test.ts > a > fixed',
  'red tooling/b/test/b.test.ts > b > never ran',
  'red tooling/c/test/c.test.ts',
  'red tooling/a/test/a.test.ts > a > still red',
  '',
].join('\n')

const lander = (input: { readonly args: ReadonlyArray<string>; readonly cwd: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const main = path.join(import.meta.dirname, '..', 'src', 'lander-main.ts')
    const child = yield* spawner.spawn(ChildProcess.make('node', [main, ...input.args], { stdin: 'ignore', cwd: input.cwd }))
    const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
      concurrency: 2,
    })
    const code = yield* child.exitCode

    return { stdout, stderr, code: Number(code) }
  }).pipe(Effect.scoped)

describe('the lander keeps its known reds', () => {
  it('drops a row whose file ran without that test failing, keeps the rest once each', () => {
    const next = LanderKnownReds.dropPassed({
      knownReds,
      ranFiles: ['tooling/a/test/a.test.ts', 'tooling/c/test/c.test.ts'],
      failingIds: ['tooling/a/test/a.test.ts > a > still red'],
    })

    assert.strictEqual(
      next,
      [
        'main 1111111 2026-12-18 09:00:00',
        'checked tooling/a/test/a.test.ts',
        'red tooling/a/test/a.test.ts > a > still red',
        'red tooling/b/test/b.test.ts > b > never ran',
        '',
      ].join('\n'),
    )
  })

  it('leaves the list untouched when the logs ran no file', () => {
    assert.strictEqual(LanderKnownReds.dropPassed({ knownReds, ranFiles: [], failingIds: [] }), knownReds)
  })

  it('names the red ids, in file order', () => {
    assert.deepStrictEqual(LanderKnownReds.redIds(knownReds), [
      'tooling/a/test/a.test.ts > a > still red',
      'tooling/a/test/a.test.ts > a > fixed',
      'tooling/b/test/b.test.ts > b > never ran',
      'tooling/c/test/c.test.ts',
      'tooling/a/test/a.test.ts > a > still red',
    ])
  })

  it.effect(
    'answers land-git.sh from the command line: kr-drop-passed rewrites the list, kr-reds prints the ids whose file exists',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lander-kr-' })
        const kr = path.join(root, 'known-reds.txt')
        const log = path.join(root, 'tests.log')
        yield* fs.writeFileString(kr, knownReds)
        yield* fs.writeFileString(
          log,
          [
            ' ✓  unit  tooling/a/test/a.test.ts (2 tests) 5ms',
            ' ✓  unit  tooling/c/test/c.test.ts (1 test) 3ms',
            ' FAIL  unit  tooling/a/test/a.test.ts > a > still red',
            '',
          ].join('\n'),
        )

        assert.deepStrictEqual(yield* lander({ args: ['kr-drop-passed', kr, log, path.join(root, 'missing.log')], cwd: root }), {
          stdout: '',
          stderr: '',
          code: 0,
        })
        assert.strictEqual(
          yield* fs.readFileString(kr),
          LanderKnownReds.dropPassed({
            knownReds,
            ranFiles: ['tooling/a/test/a.test.ts', 'tooling/c/test/c.test.ts'],
            failingIds: ['tooling/a/test/a.test.ts > a > still red'],
          }),
        )

        yield* fs.makeDirectory(path.join(root, 'tooling/a/test'), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'tooling/a/test/a.test.ts'), '')
        assert.deepStrictEqual(yield* lander({ args: ['kr-reds', kr], cwd: root }), {
          stdout: 'tooling/a/test/a.test.ts > a > still red\n',
          stderr: '',
          code: 0,
        })
        assert.deepStrictEqual(yield* lander({ args: ['kr-reds', path.join(root, 'none.txt')], cwd: root }), { stdout: '', stderr: '', code: 0 })
        assert.deepStrictEqual(yield* lander({ args: ['kr-drop-passed', path.join(root, 'none.txt'), log], cwd: root }), { stdout: '', stderr: '', code: 0 })
        assert.isFalse(yield* fs.exists(path.join(root, 'none.txt')))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
