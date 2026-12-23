import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { scratch } from '@notrecode/cli-testing/scratch'
import { cliBundle } from '@notrecode/cli-testing/served'
import { Effect, Path, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { keyCheckingServer } from './key-checking-server.ts'

/** An eval run hands the key that pays to an installed `notre`, which is the bundle: its boot and its flag tables are its own. */
describe('notre --secrets-stdin from the build', () => {
  it.live(
    'lets one command use a secret from stdin, the next one does not know it, and a refusal never repeats it',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const dirs = yield* scratch
        const bundle = path.join(yield* cliBundle, 'notre.mjs')
        const notre = (args: ReadonlyArray<string>, stdin: string) =>
          Effect.scoped(
            Effect.gen(function* () {
              const child = yield* ChildProcess.make('node', [bundle, ...args], {
                cwd: dirs.project,
                env: { NOTRECODE_HOME: dirs.home, HOME: dirs.home },
                extendEnv: true,
                stdin: Stream.make(new TextEncoder().encode(stdin)),
              })
              const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
                concurrency: 2,
              })

              return { code: Number(yield* child.exitCode), stdout, stderr }
            }),
          )
        const server = yield* keyCheckingServer('made-up-key')
        const set = yield* notre(['config', 'set', 'models.accounts', server.accounts], '')
        assert.strictEqual(set.code, 0, set.stderr)

        const handed = yield* notre(['--secrets-stdin', ...server.list], '{"HANDED":"made-up-key"}')
        assert.strictEqual(handed.code, 0, handed.stderr)
        assert.include(handed.stdout, server.opened, handed.stderr)
        assert.notInclude(`${handed.stdout}${handed.stderr}`, 'made-up-key')

        const after = yield* notre(server.list, '')
        assert.strictEqual(after.code, 0, after.stderr)
        assert.include(after.stdout, server.kept)
        assert.notInclude(after.stdout, server.opened)

        const refused = yield* notre(['--secrets-stdin', ...server.list], 'made-up-key')
        assert.strictEqual(refused.code, 2, refused.stderr)
        assert.include(refused.stderr, '--secrets-stdin <command>')
        assert.notInclude(`${refused.stdout}${refused.stderr}`, 'made-up-key')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The first test that asks for the bundle builds it.
    180_000,
  )
})
