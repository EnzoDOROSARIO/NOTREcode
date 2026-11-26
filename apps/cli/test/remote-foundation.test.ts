import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runtimeInfo } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { withCaller } from '../src/caller.ts'
import { bufferedOutput } from '../src/output.ts'
import { scratch, startCli } from './harness.ts'
import { remoteParity } from './parity.ts'

/**
 * The foundation the remote batches build on: one caller that hides where a call runs, and one parity helper that
 * proves a command prints the same locally and with `--remote-url`. Both are used by every later batch, so they are
 * proven here rather than left to the first migration.
 */

describe('the shared remote foundation', () => {
  it.live(
    'withCaller runs one handler both ways: locally in this process, remotely on the running serve',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }] } }),
        )
        const env = { MAOCODE_SECRET_ME: 'me-token' }
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        const url = yield* server.nextLine
        const buffered = yield* bufferedOutput
        const info = (target: { readonly _tag: 'Local' } | { readonly _tag: 'Remote'; readonly url: string | undefined }) =>
          withCaller(target, { capabilities: [] }, caller => caller.invoke(runtimeInfo, {})).pipe(
            // `withCaller` reads the home and resolves `secret:ME` from the environment, as a command's process does.
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                FetchHttpClient.layer,
                buffered.layer,
                ConfigProvider.layer(
                  ConfigProvider.fromEnv({
                    env: { HOME: dirs.home, MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SECRET_ME: 'me-token' },
                  }),
                ),
              ),
            ),
            Effect.mapError(error => new Error(error.message)),
          )

        const here = yield* info({ _tag: 'Local' })
        const there = yield* info({ _tag: 'Remote', url })
        assert.strictEqual(there.home, dirs.home, 'the remote call answers what the server read')
        assert.strictEqual(there.profile, 'server')
        assert.strictEqual(here.home, dirs.home)
        assert.notStrictEqual(here.profile, 'server')
        yield* server.stop
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // `mao serve` boots the whole CLI profile in this process, then one local and one remote call.
    120_000,
  )

  it.live(
    'remoteParity compares a command run locally with the same command sent to the server',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const parity = yield* remoteParity(dirs, { expose: ['@default'] })
        assert.match(parity.url, /^http:\/\//u)
        // `runs kinds` is a generated command over an operation `@default` already serves: identical both ways.
        yield* parity.check('runs-kinds', ['runs', 'kinds'])
        yield* parity.check('threads-list', ['threads', 'list'])
        yield* parity.check('threads-list-all', ['threads', 'list', '--all', '--limit', '1'])
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // `mao serve` plus six CLI boots, each opening this home's SQLite file: over 2 s at load 30.
    120_000,
  )
})
