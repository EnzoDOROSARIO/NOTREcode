import { assert, describe, it } from '@effect/vitest'
import { Disconnected, type StreamOptions, type TransportClient } from '@notrecode/transport/client'
import { Effect, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { KernelClient } from '../src/client.ts'
import { watchOf } from '../src/followed-watch.ts'

const watched = { id: 'demo.watch', input: Schema.Struct({}), output: Schema.Struct({ kind: Schema.String }) }

/** A connection whose watch fails each time it opens, after one event, and what each opening asked for. */
const failing = () => {
  const opened: Array<StreamOptions | undefined> = []
  const client: TransportClient = KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: () => Effect.die('nothing is read here'),
    invokeById: () => Effect.die('nothing is read here'),
    stream: (operation, _input, options) =>
      Stream.unwrap(
        Effect.map(Schema.decodeUnknownEffect(operation.output)({ kind: 'moved' }).pipe(Effect.orDie), event => {
          opened.push(options)
          return Stream.concat(Stream.succeed(event), Stream.fail(new Disconnected({ message: 'cut' })))
        }),
      ),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

  return { client, opened }
}

describe('watchOf', () => {
  it.effect('follows a failed watch again every 30 s when it is retried, and leaves it out otherwise', () =>
    Effect.gen(function* () {
      const once = failing()
      const again = failing()
      yield* watchOf(watched)(once.client).pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped)
      yield* watchOf(watched, { retried: true })(again.client).pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped)
      yield* TestClock.adjust('29 seconds')
      assert.deepStrictEqual([once.opened.length, again.opened.length], [1, 1])
      yield* TestClock.adjust('32 seconds')
      assert.deepStrictEqual([once.opened.length, again.opened.length], [1, 3])
    }),
  )

  it.effect('joins a stream the page already follows only when asked to', () =>
    Effect.gen(function* () {
      const { client, opened } = failing()
      yield* watchOf(watched, { late: true })(client).pipe(Stream.runDrain, Effect.ignore)
      yield* watchOf(watched)(client).pipe(Stream.runDrain, Effect.ignore)
      yield* watchOf(watched, { replay: 'latest' })(client).pipe(Stream.runDrain, Effect.ignore)
      assert.deepStrictEqual(
        opened.map(options => [options?.follow, options?.replay]),
        [
          [{ late: true }, undefined],
          [undefined, undefined],
          [undefined, 'latest'],
        ],
      )
    }),
  )
})
