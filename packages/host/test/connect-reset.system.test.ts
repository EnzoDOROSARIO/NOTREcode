import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { nodeHost } from '../src/node.ts'

const Report = Schema.fromJsonString(Schema.Struct({ failed: Schema.Number, uncaught: Schema.Array(Schema.String) }))
/** On macOS, about one dial in two hits the refusal without the guard (Node 24.21.0), so forty never miss it. */
const attempts = 40

const dials = Effect.fn('connect reset dials')(function* (kind: 'fetch' | 'websocket') {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* path.fromFileUrl(new URL('./fixtures/connect-reset-child.ts', import.meta.url))

  return yield* Schema.decodeEffect(Report)(yield* spawner.string(ChildProcess.make(nodeHost.execPath, [child, kind, String(attempts), 'guarded'])))
})

describe('surviveConnectReset', () => {
  it.layer(NodeServices.layer)(it => {
    // Boots two Node children, which can outlast the default on a loaded machine.
    it.effect(
      'a server that resets a connection before the first write fails that call, and nothing escapes it',
      () =>
        Effect.gen(function* () {
          const [fetched, socket] = yield* Effect.all([dials('fetch'), dials('websocket')], { concurrency: 'unbounded' })
          assert.deepStrictEqual(fetched, { failed: attempts, uncaught: [] })
          assert.deepStrictEqual(socket, { failed: attempts, uncaught: [] })
        }),
      30_000,
    )
  })
})
