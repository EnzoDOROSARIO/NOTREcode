import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { HostLifetime } from '@notrecode/runtime-contracts/services'
import { Effect, Fiber } from 'effect'
import { integrationsEnqueue } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, jj, platform, preparedThread } from './harness.ts'

/**
 * `notre review accept --integrate` beside `notre serve`: the one-shot process records the entry and exits, and the
 * serving process must land it without a restart or an enqueue of its own.
 */
describe('an entry a one-shot process queued', () => {
  it.live(
    'lands in the runtime that is already pumping',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const filename = yield* database
        const serve = yield* boot({ filename, sharedBus: true })
        const thread = yield* preparedThread(serve, { root, title: 'reviewed', file: 'a.txt', content: 'a\n', message: 'reviewed adds a.txt' })
        const watched = yield* collect(serve, 1)

        const queued = yield* Effect.scoped(
          Effect.gen(function* () {
            const oneShot = yield* boot({ filename, sharedBus: true }).pipe(Effect.provideService(HostLifetime, { submitOnly: true }))
            return yield* oneShot.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
          }),
        )
        assert.strictEqual(queued.status, 'queued', 'the one-shot process pumps nothing')

        const { latest } = yield* Fiber.join(watched).pipe(Effect.timeout('20 seconds'))
        assert.strictEqual(latest.get(queued.id)?.status, 'landed')
        assert.include(yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'description.first_line()'], root), 'reviewed adds a.txt')
      }).pipe(Effect.provide(platform)),
    // Two kernels and a real jj landing: the same bound as the queue's other system tests.
    60_000,
  )
})
