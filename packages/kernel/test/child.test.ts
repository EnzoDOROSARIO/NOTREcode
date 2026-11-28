import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem } from 'effect'
import { jj, runChild } from './child.ts'

describe('the shared child runner', () => {
  it.live('collects both streams of a child that exits zero', () =>
    Effect.gen(function* () {
      const run = yield* runChild({ command: 'node', args: ['-e', 'process.stdout.write("out"); process.stderr.write("err")'] })

      assert.strictEqual(run.stdout, 'out')
      assert.strictEqual(run.stderr, 'err')
      assert.strictEqual(run.exitCode, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps a non-zero exit a value rather than a failure, so the test can assert on it', () =>
    Effect.gen(function* () {
      const run = yield* runChild({ command: 'node', args: ['-e', 'process.stderr.write("boom"); process.exit(3)'] })

      assert.strictEqual(run.stderr, 'boom')
      assert.strictEqual(run.exitCode, 3)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('runs a child in the cwd and environment the test chose', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      // macOS reports `/private/var` from a child: compare real paths, not the temp prefix.
      const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      const run = yield* runChild({ command: 'node', args: ['-p', 'process.cwd() + "|" + process.env.TEST_MARK'], cwd: dir, env: { TEST_MARK: 'here' } })

      assert.strictEqual(run.stdout.trim(), `${dir}|here`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('drops a child with the signal the test asked for', () =>
    Effect.gen(function* () {
      const run = yield* runChild({ command: 'node', args: ['-e', 'process.stdout.write("done")'], killSignal: 'SIGKILL' })

      assert.strictEqual(run.stdout, 'done')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('returns stdout, and fails with the stderr of a jj that refuses', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped()

      const refused = yield* Effect.exit(jj({ args: ['show', '@'], cwd: dir }))
      assert.isTrue(Exit.isFailure(refused), 'a jj that refuses is a failure, not an empty stdout')
      assert.include(refused._tag === 'Failure' ? Cause.pretty(refused.cause) : '', 'no jj repo', 'the reason comes from jj')

      yield* jj({ args: ['git', 'init'], cwd: dir })
      assert.strictEqual(yield* jj({ args: ['describe', '-m', 'base'], cwd: dir }), '', 'a quiet jj prints nothing')
      assert.include(yield* jj({ args: ['log', '--no-graph', '-T', 'description'], cwd: dir }), 'base')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
