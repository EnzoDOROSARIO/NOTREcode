import { HtmlLocator, HtmlPlay } from '@effect/ui/html/testing'
import { Locator, TestHost } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect } from 'effect'
import { Watchtower } from '../src/ui/watchtower.ts'

/** The panel's three reads against a server that refuses them: the real `LoadOverview`, not a message a test wrote. */

const refused = { ok: false as const, error: 'WatchtowerFailure: the catalog is unreadable' }

describe('what Watchtower shows when its reads are refused', () => {
  it.effect('offers Retry when all three failed, and Retry reads again', () =>
    Effect.gen(function* () {
      const asked: Array<string> = []
      const kernel = yield* SceneKernel.make({
        scene: 'watchtower-refused',
        fixtures: ['watchtower.sources', 'watchtower.featuremap', 'watchtower.diff'].map(operation => ({ operation, reply: refused })),
      })
      const client: typeof kernel.client = {
        ...kernel.client,
        invoke: (operation, input, options) => {
          asked.push(operation.id)
          return kernel.client.invoke(operation, input, options)
        },
      }
      const play = yield* HtmlPlay.make(Watchtower, {}).pipe(Effect.provide(TestHost.layer()), Effect.provideService(KernelClient, KernelClient.of(client)))
      yield* play.expect(HtmlLocator.role('alert')).toHaveText(/^Couldn’t read the watched projects\. Nothing was changed\..*Retry$/su)
      yield* play.click(HtmlLocator.role('button', { name: 'Retry' }))
      yield* play.expect(HtmlLocator.role('button', { name: 'Retry' })).toExist()
      assert.strictEqual(asked.length, 6)
    }),
  )

  it.effect('one refused read says why and leaves the other sections drawn', () =>
    Effect.gen(function* () {
      const kernel = yield* SceneKernel.make({
        scene: 'watchtower-one-refused',
        fixtures: [
          { operation: 'watchtower.sources', reply: { ok: true, output: [{ source: { id: 'alpha', name: 'Alpha' }, lastScanAt: null, lastHead: null }] } },
          { operation: 'watchtower.featuremap', reply: refused },
          { operation: 'watchtower.diff', reply: refused },
        ],
      })
      const play = yield* HtmlPlay.make(Watchtower, {}).pipe(
        Effect.provide(TestHost.layer()),
        Effect.provideService(KernelClient, KernelClient.of(kernel.client)),
      )
      yield* play.expect(Locator.attr('data-attention', 'never')).toExist()
      yield* play.expect(HtmlLocator.role('alert')).toHaveText(/the catalog is unreadable/u)
    }),
  )
})
