import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, Exit, Fiber, Queue, Schema, Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { makeSupervisorClient, type SupervisorClient } from '../src/supervisor/client.ts'
import { installation } from './harness.ts'

const list = (client: SupervisorClient) => client.call({ op: 'list', input: {}, output: Schema.Unknown })

/**
 * Two reads found no supervisor as a server closed. The first was starting one; its end let the second start another,
 * on a fiber nobody ended, and that one came up after the server was gone and wrote its folder back into the removed
 * home (2026-12-25: one of sixteen simulated pages left `notre supervisor home` behind).
 */
describe('a supervisor that is still starting when its client closes', () => {
  it.live('is ended, whichever caller started it, and a later call starts none', () =>
    Effect.gen(function* () {
      const { home } = yield* installation
      const host = yield* Host
      const real = yield* ChildProcessSpawner.ChildProcessSpawner
      const started = yield* Queue.unbounded<ChildProcessSpawner.ChildProcessHandle>()
      const spawner = ChildProcessSpawner.make(command => Effect.tap(real.spawn(command), handle => Queue.offer(started, handle)))
      const scope = yield* Scope.make()
      // A program that stays and never answers: a supervisor that is still loading.
      const client = yield* makeSupervisorClient({ home, command: { command: host.execPath, args: ['-e', 'setInterval(() => {}, 1000)', '--'] } }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Scope.provide(scope),
      )

      const first = yield* Effect.forkScoped(list(client))
      const before = yield* Queue.take(started)
      const second = yield* Effect.forkScoped(Effect.flip(list(client)))
      yield* Fiber.interrupt(first)
      const after = yield* Queue.take(started)
      assert.isFalse(yield* before.isRunning, 'the caller that left ended its own start')

      yield* Scope.close(scope, Exit.void)
      assert.isFalse(yield* after.isRunning, 'closing the client ended the start under way')
      assert.strictEqual((yield* Fiber.join(second))._tag, 'SupervisorUnavailable')

      assert.strictEqual((yield* Effect.flip(list(client)))._tag, 'SupervisorUnavailable')
      assert.strictEqual(yield* Queue.size(started), 0, 'a closed client starts nothing')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
