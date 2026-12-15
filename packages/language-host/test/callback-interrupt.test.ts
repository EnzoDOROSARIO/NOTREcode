import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber, FileSystem, Path, Schema } from 'effect'
import { makeLanguageHost } from '../src/index.ts'
import { demo, noGrant, platform } from './harness.ts'

const callee = defineOperation({
  id: 'probe.callee',
  kind: 'query',
  description: 'Never answers on its own: the call that reaches it must be able to interrupt it.',
  input: Schema.Struct({}),
  output: Schema.String,
})

/** A kernel plugin whose `probe.callee` reports when it starts and when it is interrupted. */
const calleePlugin = (started: Deferred.Deferred<void>, interrupted: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'probe-kernel',
    version: '1.0.0',
    operations: [callee],
    setup: Effect.succeed([
      contribute(callee).impl({
        name: 'waits',
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.asVoid(Deferred.succeed(interrupted, undefined))),
          ),
      }),
    ]),
  })

/** A throwaway Lua plugin beside the examples, whose one handler calls back into the kernel and waits for the answer. */
const scripted = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lua-interrupt-' })
  yield* fs.writeFileString(
    path.join(root, 'probe.lua'),
    `
return {
  protocol = 1,
  plugin = { id = 'probe', version = '1.0.0' },
  operations = { { id = 'probe.call', kind = 'query', description = 'Calls probe.callee and waits for its answer.', input = { type = 'object', properties = {} }, output = { type = 'string' }, expose = { internal = 'a test probe' } } },
  contributions = { { name = 'call', operation = 'probe.call', phase = 'impl', run = function(_, ctx)
    local value, err = notrecode.invoke(ctx, 'probe.callee', {})
    if err ~= nil then return nil, err end
    return value
  end } },
}
`,
  )

  return { id: 'probe', version: '1.0.0', kind: 'lua' as const, root, entry: ['probe.lua'], grant: { ...noGrant, operations: ['probe.*'] } }
})

describe('language host callbacks', () => {
  it.effect('interrupting a script’s call interrupts its kernel callback', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const interrupted = yield* Deferred.make<void>()
      const host = yield* makeLanguageHost()
      const kernel = yield* makeKernel([demo, calleePlugin(started, interrupted), host.plugin(yield* scripted)])
      const fiber = yield* Effect.forkScoped(kernel.invokeEncoded('probe.call', {}))
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)
      assert.isTrue(yield* Deferred.isDone(interrupted))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
