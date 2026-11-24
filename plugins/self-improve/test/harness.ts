import { NodeServices } from '@effect/platform-node'
import { definePlugin, defineOperation, contribute, type Invocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Schema } from 'effect'

/** A fresh SQLite file for the whole test; kernels built in the test share it. */
export const database = Layer.unwrap(
  Effect.map(
    Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'self-improve-' })),
    directory => node({ filename: `${directory}/self-improve.db` }),
  ),
).pipe(Layer.provide(NodeServices.layer))

export const inThread = (thread: string, kind: 'human' | 'agent' = 'agent'): Invocation => ({
  participant: kind === 'agent' ? { id: 'coder', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } } : { id: 'alice', kind: 'human' },
  scope: { thread },
  correlationId: `test-${thread}`,
})

export class DemoFailure extends Schema.TaggedError<DemoFailure>()('DemoFailure', { message: Schema.String, hint: Schema.String }) {}

export const demoFlaky = defineOperation({
  id: 'demo.flaky',
  kind: 'mutation',
  description: 'Fails when asked to. Runs only when the user asked.',
  input: Schema.Struct({ fail: Schema.Boolean, waitMs: Schema.optionalKey(Schema.Int) }),
  output: Schema.Struct({ ok: Schema.Boolean }),
  error: DemoFailure,
})

/** One operation that fails on demand and can take simulated time, so collectors have something to observe. */
export const demoPlugin = definePlugin({
  id: 'demo',
  version: '1.0.0',
  operations: [demoFlaky],
  setup: Effect.succeed([
    contribute(demoFlaky).impl({
      name: 'demo',
      run: input =>
        Effect.gen(function* () {
          if (input.waitMs !== undefined) yield* Effect.sleep(input.waitMs)
          if (input.fail) return yield* new DemoFailure({ message: 'disk /tmp/x1234 is full', hint: 'free space and retry' })
          return { ok: true }
        }),
    }),
  ]),
})
