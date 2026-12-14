import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { RestartFailures } from '../src/restart-failure.ts'

/**
 * Owner 2026-12-14: Update then restart left the old build serving. The next server had refused the config and said so in
 * serve.log, while the terminal said "read why in serve.log" and the Update panel still said "restart the server to run it".
 */
const refused = [
  'took http://127.0.0.1:7340 over from pid 74595 (a different build), which finishes its runs and exits',
  'error: /Users/me/.notrecode/config.json: Expected no excess property — at ["fleet"]. Fix or remove the reported keys; the runtime README lists every setting.',
  'hint: Fix or remove the reported keys; the runtime README lists every setting.',
  '',
].join('\n')

describe('a restart whose next server stopped before it served', () => {
  it('names the error and the hint the next server printed, and how to restart again', () => {
    const said = RestartFailures.describe({ output: refused, log: '/home/logs/serve.log', retry: 'run `notre serve --restart`' })
    assert.strictEqual(
      said.error,
      '/Users/me/.notrecode/config.json: Expected no excess property — at ["fleet"]. Fix or remove the reported keys; the runtime README lists every setting.',
    )
    assert.strictEqual(
      said.hint,
      'Fix or remove the reported keys; the runtime README lists every setting. Then run `notre serve --restart` (full output: /home/logs/serve.log).',
    )
  })

  it('points at the log when the next server printed no error', () => {
    const said = RestartFailures.describe({ output: 'http://127.0.0.1:7340\n', log: '/home/logs/serve.log', retry: 'restart again' })
    assert.include(said.error, 'printing no error')
    assert.strictEqual(said.hint, 'Read why in /home/logs/serve.log, fix what it reports, then restart again.')
  })

  it.effect('is recorded in the home, read back, and forgotten once a server serves; only the output after the offset counts', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-restart-failure-' })
      const log = path.join(home, 'logs', 'serve.log')
      yield* fs.makeDirectory(path.dirname(log), { recursive: true })
      yield* fs.writeFileString(log, 'error: an older failure\n')
      const offset = yield* RestartFailures.logSize(log)
      yield* fs.writeFileString(log, `error: an older failure\n${refused}`)
      const said = RestartFailures.describe({ output: yield* RestartFailures.outputSince(log, offset), log, retry: 'restart again' })
      assert.include(said.error, 'Expected no excess property')

      assert.isTrue(Option.isNone(yield* RestartFailures.read(home)))
      yield* RestartFailures.write(home, { at: 1, nextPid: 50757, target: null, ...said, log })
      assert.deepInclude(Option.getOrUndefined(yield* RestartFailures.read(home)), { nextPid: 50757, error: said.error })
      yield* RestartFailures.clear(home)
      assert.isTrue(Option.isNone(yield* RestartFailures.read(home)))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
