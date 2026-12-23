import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Effect } from 'effect'
import { keyCheckingServer } from './key-checking-server.ts'

describe('notre --secrets-stdin', () => {
  it.live(
    'lets one command use a secret from stdin, and the next one does not know it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const notre = (args: ReadonlyArray<string>, stdin = '') => runCliIn({ home: dirs.home, project: dirs.project, args, stdin })
        const server = yield* keyCheckingServer('made-up-key')
        const set = yield* notre(['config', 'set', 'models.accounts', server.accounts])
        assert.isTrue(set.success, set.output)
        const handed = yield* notre(['--secrets-stdin', ...server.list], '{"HANDED":"made-up-key"}')
        assert.isTrue(handed.success, handed.output)
        assert.include(handed.stdout, server.opened, handed.output)
        assert.notInclude(handed.output, 'made-up-key')
        const after = yield* notre(server.list)
        assert.include(after.stdout, server.kept)
        assert.notInclude(after.stdout, server.opened)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses anything else on stdin with the shape it wants, and never repeats what it read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        for (const stdin of ['', 'made-up-key', '["made-up-key"]', '{"HANDED":{"made-up-key":1}}', '{"made-up-key":"value"}']) {
          const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['--secrets-stdin', 'models', 'list'], stdin })
          assert.isFalse(refused.success, stdin)
          assert.strictEqual(refused.exitCode, 2)
          assert.include(refused.failure?.hint, '--secrets-stdin <command>')
          assert.notInclude(`${refused.output}${refused.failure?.message}`, 'made-up-key')
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
