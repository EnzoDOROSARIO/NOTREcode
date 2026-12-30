import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { toasts } from '@notrecode/web-plugin/toast'
import { Effect, Layer, Schema, Stream } from 'effect'
import type { StartSelection } from '../src/contracts.ts'
import { BacklogMessage, StartPicked } from '../src/ui/board.ts'

const route = { model: 'codex/gpt-6-sol', account: 'codex-work', effort: 'high' as const }

/** A client that answers `backlog.startSelection` with `answer`, decoded through the operation's own output Schema. */
const clientAnswering = (answer: typeof StartSelection.Encoded) =>
  KernelClient.of({
    participant: { id: 'local', kind: 'human' },
    invoke: (operation, _input) =>
      operation.id !== 'backlog.startSelection'
        ? Effect.die(new Error(`unexpected operation ${operation.id}`))
        : Schema.decodeUnknownEffect(operation.output)(answer).pipe(Effect.orDie),
    invokeById: () => Effect.die('no invokeById in this test'),
    stream: () => Stream.empty,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

/** The command's read is typed with the framework's own service; a unit test provides none, so it is cast here. */
// SAFETY: this command only calls KernelClient, which the test provides, and never asks for the framework's service.
const alone = <A>(answer: Effect.Effect<A, never, Command.FrameworkService>) => answer as Effect.Effect<A>

const startWith = (answer: typeof StartSelection.Encoded, mode: 'each' | 'one') =>
  Effect.gen(function* () {
    const heard: Array<string> = []
    const off = toasts.subscribe(input => heard.push(input.message))
    const message = yield* Effect.gen(function* () {
      const start = yield* StartPicked

      return yield* alone(start({ ids: ['k3f9', 'm4q2'], mode, project: '', route }))
    }).pipe(
      Effect.provide(StartPicked.layer.pipe(Layer.provide(Layer.succeed(KernelClient, clientAnswering(answer))))),
      Effect.ensuring(Effect.sync(off)),
    )

    return { heard, message }
  })

// Owner, #180: "Started one thread for 2 items" as a line in the board moved the panel; it is the page's notice now.
describe('starting picked items', () => {
  it.effect('says what started in the page notice, and the board message carries no line to draw', () =>
    Effect.gen(function* () {
      const { heard, message } = yield* startWith({ mode: 'one', threads: [], started: ['k3f9', 'm4q2'], failed: [] }, 'one')
      assert.deepStrictEqual(heard, ['Started one thread for 2 items.'])
      assert.deepStrictEqual(message, BacklogMessage.PickedStarted({ started: ['k3f9', 'm4q2'], failed: [] }))
    }),
  )

  it.effect('an item that did not start says why and what to do next in the same notice, and stays picked', () =>
    Effect.gen(function* () {
      const { heard, message } = yield* startWith(
        { mode: 'each', threads: [], started: ['k3f9'], failed: [{ id: 'm4q2', message: 'not ready', hint: 'finish b:p7r2 first' }] },
        'each',
      )
      assert.deepStrictEqual(heard, ['Started 1 thread. b:m4q2 did not start: not ready — finish b:p7r2 first'])
      assert.deepStrictEqual(message, BacklogMessage.PickedStarted({ started: ['k3f9'], failed: ['m4q2'] }))
    }),
  )
})
