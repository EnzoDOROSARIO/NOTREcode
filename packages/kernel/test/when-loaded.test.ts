import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { contribute } from '../src/contribution.ts'
import { makeKernel } from '../src/kernel.ts'
import { definePlugin } from '../src/plugin.ts'
import { whenLoaded } from '../src/when-loaded.ts'
import { coreThreads, threadsList } from './fixtures.ts'

const renamer = definePlugin({
  id: 'renamer',
  version: '1.0.0',
  setup: Effect.succeed([
    whenLoaded(
      contribute(threadsList).finalize({
        name: 'shout',
        map: threads => Effect.succeed(threads.map(thread => ({ ...thread, title: thread.title.toUpperCase() }))),
      }),
    ),
  ]),
})

describe('whenLoaded', () => {
  it.live('applies the contribution when the target operation is loaded', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([coreThreads, renamer])
      const threads = yield* kernel.invoke(threadsList, { project: 'p1' })
      assert.deepStrictEqual(
        threads.map(thread => thread.title),
        ['FIX LOGIN', 'WRITE DOCS'],
      )
    }),
  )

  it.live('skips the contribution, and still loads the plugin, when the target operation is absent', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([renamer])
      assert.isFalse((yield* kernel.operations).some(operation => operation.id === threadsList.id))
    }),
  )
})
