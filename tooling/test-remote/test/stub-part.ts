import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, Layer, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runCoded } from '../../vitest/run-program.ts'
import { servePrograms } from '../../vitest/serve-programs.ts'
import { testRemote } from '../client.ts'

/** The client of every part, here: a Node start loads it for 1.4 s of CPU. It ends as main.ts does, a failure it did not name being 1. */
const serveClient = servePrograms(({ args, cwd, env }) =>
  runCoded(
    testRemote(args).pipe(
      Effect.catchCause(() => Effect.succeed(1)),
      Effect.provide(Layer.merge(NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)),
    ),
    { args, cwd, env, extendEnv: false },
  ),
)

/** One part of `detached-stub.sh` as a test. It starts some hundred short shell processes, so a loaded host gets 30 s for it. */
export const stubPart = (part: string, checks: number, limitMs = 30_000) =>
  it.effect(
    `${part}: ${String(checks)} checks of the stub`,
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const port = yield* serveClient
        const handle = yield* spawner.spawn(
          ChildProcess.make('bash', [new URL('./detached-stub.sh', import.meta.url).pathname, part], {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: { DETACHED_SERVED: String(port) },
            extendEnv: true,
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 'unbounded' },
        )
        assert.strictEqual(Number(code), 0, `${stdout}\n${stderr}`)
        assert.include(stdout, `pass=${String(checks)} fail=0`)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    limitMs,
  )
