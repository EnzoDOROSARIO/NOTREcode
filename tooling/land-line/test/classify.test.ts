import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `classify.sh` is the one list `land-line.sh` (intake) and the lander share, so a wrong row is a wrong resolution on
 * both sides: a picture or a snapshot must take main's side, and every Markdown file now goes through the resolver
 * instead of stopping with `UNHANDLED` (READMEs and `VISION.md` were the two hot ones). The rows themselves live in
 * `classify-stub.sh` beside the script, where the shell can be read without a build.
 */
const timeout = 60_000
const stub = new URL('./classify-stub.sh', import.meta.url).pathname

const exec = (command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(command, [...args], { extendEnv: true }))
      const [exitCode, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))], { concurrency: 'unbounded' })

      return { exitCode: Number(exitCode), output }
    }),
  )

describe('classify.sh', () => {
  it.effect(
    'every row the two resolvers share, with no failure',
    () =>
      Effect.gen(function* () {
        const result = yield* exec('bash', [stub])
        assert.strictEqual(result.exitCode, 0, result.output)
        assert.match(result.output, /pass=\d+ fail=0/)
        for (const row of ['VISION.md → merge', 'README.md → merge', 'apps/web/artifacts/scene-x-1280-dark.snap → capture'])
          assert.ok(result.output.includes(row), `${row} missing:\n${result.output}`)
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
