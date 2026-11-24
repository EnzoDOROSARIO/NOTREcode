import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

describe('docs:check', () => {
  // Six `mao` boots (the registry, the commands with their generated rows, the settings) in parallel: seconds.
  it.live(
    'the committed reference pages match what the registry generates, and every page renders',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const host = yield* Host
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
        const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, [main, 'check'], { stdin: 'ignore' }))
        const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
          concurrency: 2,
        })
        const code = yield* handle.exitCode
        assert.strictEqual(code, 0, `${stdout}\n${stderr}`)
        assert.match(stdout, /docs are current: 3 reference pages, \d+ pages render/u)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  )
})
