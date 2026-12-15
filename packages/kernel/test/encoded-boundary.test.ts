import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { contribute } from '../src/contribution.ts'
import { type WireError } from '../src/errors.ts'
import { makeKernel } from '../src/kernel.ts'
import { type AnyOperation, defineOperation } from '../src/operation.ts'
import { definePlugin } from '../src/plugin.ts'

/** An error an operation never declares: a plugin registered through `AnyOperation` can fail with one. */
class StoreClosed extends Schema.TaggedError<StoreClosed>()('StoreClosed', { message: Schema.String }) {}

/**
 * The registry hands a plugin an operation as `AnyOperation`, where the error channel is erased. A plugin written against
 * that view (a tool list it learned at runtime) can therefore fail with a tag its operation never declared.
 */
const notesForget: AnyOperation = defineOperation({
  id: 'notes.forget',
  kind: 'query',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.String,
})

const notesWatch: AnyOperation = defineOperation({
  id: 'notes.watch',
  kind: 'subscription',
  input: Schema.Struct({}),
  output: Schema.String,
})

const forgetful = definePlugin({
  id: 'forgetful',
  version: '1.0.0',
  operations: [notesForget, notesWatch],
  setup: Effect.succeed([
    contribute(notesForget).impl({ name: 'impl', run: () => Effect.fail(new StoreClosed({ message: 'the store is closed' })) }),
    contribute(notesWatch).impl({ name: 'impl', run: () => Stream.make('n1') }),
  ]),
})

describe('encoded boundary', () => {
  it.live('an undeclared tagged error crosses the encoded boundary with its tag', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([forgetful])
      const failure = yield* Effect.flip(kernel.invokeEncoded(notesForget.id, { id: 'n1' }))
      assert.strictEqual(failure._tag, 'OperationFailed')
      assert.deepStrictEqual(
        failure._tag === 'OperationFailed' ? failure.error : undefined,
        { _tag: 'StoreClosed', message: 'the store is closed' },
        'the tag and the fields survive the encoded boundary instead of collapsing into a string',
      )
    }),
  )

  it.live('an encoded call is JSON on both channels, so a transport reads it without a cast', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([forgetful])
      const unary: Effect.Effect<Schema.Json, WireError> = kernel.invokeEncoded(notesForget.id, { id: 'n1' })
      assert.strictEqual((yield* Effect.flip(unary))._tag, 'OperationFailed')
      const elements: Stream.Stream<Schema.Json, WireError> = kernel.streamEncoded(notesWatch.id, {})
      assert.deepStrictEqual(Array.from(yield* Stream.runCollect(elements)), ['n1'])
    }),
  )
})
