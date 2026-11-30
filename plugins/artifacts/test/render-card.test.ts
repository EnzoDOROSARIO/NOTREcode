import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { Effect } from 'effect'
import { artifactsKernel, scratch } from './harness.ts'

describe('page and diagram cards (artifacts.put tool rows)', () => {
  it.live('is contributed under each artifacts.put tool row as an Effect UI module (drawn in render-card-ui.test.ts)', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({ scratch: dir, providers: [layoutPlugin()] })
      const entries = yield* kernel.invoke(uiContributions, { slot: 'timeline.card:artifacts.put' })
      assert.deepStrictEqual(
        entries.map(entry => [entry.id, entry.source]),
        [['artifacts.render-card', { _tag: 'Module', path: 'ui/render-card.js', version: 2 }]],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('cards: false contributes nothing', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({ scratch: dir, providers: [layoutPlugin()], artifacts: { cards: false } })
      assert.deepStrictEqual(yield* kernel.invoke(uiContributions, { slot: 'timeline.card:artifacts.put' }), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
