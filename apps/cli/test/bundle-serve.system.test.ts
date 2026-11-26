import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, Fiber, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const root = new URL('../../../', import.meta.url)

/** Starts `mao serve --port 0` from a built artifact and returns its first stdout line (the URL), then stops it. */
const firstServeLine = (command: ReadonlyArray<string>, env: Record<string, string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [binary = 'node', ...rest] = command
      const child = yield* spawner.spawn(ChildProcess.make(binary, [...rest, 'serve', '--port', '0'], { cwd, env, extendEnv: true }))
      const stderr = yield* Effect.forkScoped(Stream.mkString(Stream.decodeText(child.stderr)))
      const line = yield* child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead, Effect.timeout(Duration.seconds(60)))
      if (Option.isSome(line)) return line.value
      yield* child.exitCode
      return `exited without a URL: ${yield* Fiber.join(stderr)}`
    }),
  )

describe('mao serve from the build', () => {
  it.live(
    'binds and prints its URL from the Node bundle and from the Bun bytecode binary',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const project = yield* path.fromFileUrl(root)
          const work = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-bundle-serve-' })
          const dist = path.join(work, 'dist')
          const home = path.join(work, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            JSON.stringify({ server: { tokens: [{ token: 'secret:SERVE_TEST', participant: { id: 'test', kind: 'human' } }] } }),
          )
          const env = { MAOCODE_HOME: home, MAOCODE_SECRET_SERVE_TEST: 'serve-test-only' }

          const built = yield* spawner.exitCode(
            ChildProcess.make('node', [path.join(project, 'apps/cli/build.ts'), '--out-dir', dist], { cwd: project, stdout: 'ignore', stderr: 'inherit' }),
          )
          assert.strictEqual(built, 0)

          assert.match(yield* firstServeLine(['node', path.join(dist, 'mao.mjs')], env, work), /^http:\/\/127\.0\.0\.1:\d+$/u)
          const binary = path.join(dist, 'mao-bun-bytecode')
          // The build skips the binary where Bun is missing; where it is built, it must serve like the bundle.
          if (yield* fs.exists(binary)) assert.match(yield* firstServeLine([binary], env, work), /^http:\/\/127\.0\.0\.1:\d+$/u)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // A rolldown build, a Bun compile (~80 MiB) and two server boots.
    180_000,
  )
})
