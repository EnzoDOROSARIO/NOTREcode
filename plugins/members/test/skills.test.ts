import { assert, it } from '@effect/vitest'
import { Effect } from 'effect'
import { boot, dave, scene } from './thread-scene.ts'

it.live('skill queries require read access only when a thread is named', () =>
  boot(
    Effect.gen(function* () {
      const { said, secret, shared } = yield* scene
      for (const [operation, input] of [
        ['skills.list', {}],
        ['skills.get', { name: 'megacook' }],
      ] as const) {
        assert.include(yield* said(dave, operation, input), 'megacook', operation)
        assert.include(yield* said(dave, operation, { ...input, thread: shared.id }), 'megacook', operation)
        assert.strictEqual(yield* said(dave, operation, { ...input, thread: secret.id }), 'OperationDenied', operation)
      }
    }),
    { also: ['skills'] },
  ),
)
