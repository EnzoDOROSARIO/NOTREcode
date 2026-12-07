import { assert, describe, it } from '@effect/vitest'
import { chatBridgeServe } from '@maocode/chat-bridge/contracts'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { Deferred, Duration, Effect, Layer, Option, Stream } from 'effect'
import { operationsList, Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * A `mao serve` that handed its port to a successor keeps its kernel to finish its runs, but the successor already runs
 * the trigger supervisor, the chat listener and the relay connection: a draining server that kept its own would fire
 * schedules twice and answer chat messages twice (plans/03-harness.md, zero-downtime restart, open row).
 */
const listenerPlugin = (options: { readonly started: Deferred.Deferred<void>; readonly stopped: Deferred.Deferred<void> }) =>
  definePlugin({
    id: 'fixture-chat-listener',
    version: '1.0.0',
    operations: [chatBridgeServe],
    setup: Effect.succeed([
      contribute(chatBridgeServe).impl({
        name: 'fixture-chat-listener',
        run: () =>
          Stream.unwrap(Effect.as(Deferred.succeed(options.started, undefined), Stream.never)).pipe(
            Stream.ensuring(Deferred.succeed(options.stopped, undefined)),
          ),
      }),
    ]),
  })

describe('a served runtime handing its port over', () => {
  it.live(
    'stops its chat listener with the listener and keeps answering operations',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, {
          server: { port: 0, tokens: [{ token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } }] },
        })
        const started = yield* Deferred.make<void>()
        const stopped = yield* Deferred.make<void>()
        yield* Effect.gen(function* () {
          const runtime = yield* Runtime
          yield* Deferred.await(started)
          yield* runtime.release
          const stoppedInTime = yield* Deferred.await(stopped).pipe(Effect.timeoutOption(Duration.seconds(5)))
          assert.isTrue(Option.isSome(stoppedInTime), 'the chat listener still runs after release: the successor runs its own')
          const listed = yield* (yield* Kernel).invoke(operationsList, {})
          assert.isAbove(listed.operations.length, 0, 'the kernel keeps serving the runs it finishes')
        }).pipe(
          Effect.provide(
            server({ project: dirs.project, pluginLoad: 'off', plugins: [listenerPlugin({ started, stopped })] }).pipe(
              Layer.provide(environment({ MAOCODE_HOME: dirs.home, MAOCODE_SECRET_OWNER: 'owner-token-7d2a' })),
            ),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // It boots the server profile once.
    30_000,
  )
})
