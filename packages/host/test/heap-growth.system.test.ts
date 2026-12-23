import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { heapGrowthFlags } from '../src/heap-growth.ts'
import { nodeHost } from '../src/node.ts'

const Tags = Schema.fromJsonString(Schema.Tuple([Schema.Number, Schema.Number]))

/** V8 answers one tag per set of flags, so an equal tag means the same flags are on. */
const tags = Effect.fn('heap growth tags')(function* (flags: ReadonlyArray<string>, mode: 'cap' | 'plain') {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* path.fromFileUrl(new URL('./fixtures/heap-growth-child.ts', import.meta.url))

  return yield* Schema.decodeEffect(Tags)(yield* spawner.string(ChildProcess.make(nodeHost.execPath, [...flags, child, mode])))
})

describe('capHeapGrowth', () => {
  it.layer(NodeServices.layer)(it => {
    // Boots three Node children, which can outlast the default on a loaded machine.
    it.effect(
      'a process that outlives the delay runs with the same flags as one started with them',
      () =>
        Effect.gen(function* () {
          const [capped, plain, started] = yield* Effect.all([tags([], 'cap'), tags([], 'plain'), tags(heapGrowthFlags, 'plain')], {
            concurrency: 'unbounded',
          })
          assert.strictEqual(capped[0], plain[0], 'nothing changes before the delay')
          assert.strictEqual(plain[1], plain[0])
          assert.strictEqual(capped[1], started[1])
          assert.notStrictEqual(capped[1], capped[0])
        }),
      15_000,
    )
  })
})
