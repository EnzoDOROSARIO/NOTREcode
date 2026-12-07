import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { ModelRequest, ModelRoute } from '../src/contracts.ts'
import { modelsRoutes } from '../src/routes-contracts.ts'
import { scriptedModels } from '../src/scripted.ts'
import type { ModelsSettings } from '../src/settings.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

/**
 * The account half of a route. The real case is the owner's executor agent (read from his config, never written):
 * `opencode-go/deepseek-v4.1-flash` paid by `opencode-go_mathias`, then the same model paid by `opencode-go_alex`.
 */
const flash = 'go/flash'
const glm = 'go/glm'
const mathias = 'go_mathias'
const alex = 'go_alex'
const bob = 'go_bob'

/** Three accounts for the `go` provider, in the order `models.payers` reads them from the settings. */
const paying: ModelsSettings = {
  accounts: [mathias, alex, bob].map(id => ({ id, provider: 'go', apiKey: 'secret:GO_KEY' })),
}

type Outcome = 'quota' | 'rate-limited' | 'auth'

/** A provider whose answer depends on the model and account a call was pinned to, recording each call it saw. */
const byAccount = (answers: Record<string, Outcome | string>) => {
  const seen: Array<string> = []
  const plugin = scriptedModels({
    provider: 'go',
    models: ['flash', 'glm'],
    repeat: true,
    turns: [
      request => {
        const call = `${request.model}@${request.account ?? 'none'}`
        seen.push(call)
        const answer = answers[call] ?? answers[request.account ?? 'none'] ?? 'no answer scripted'
        return answer === 'quota' || answer === 'rate-limited' || answer === 'auth' ? { fail: answer } : { text: [answer] }
      },
    ],
  })
  return { seen, plugin }
}

const routed = (...routes: ReadonlyArray<ModelRoute>): ModelRequest => ({ ...ask(routes[0]?.model ?? flash, 'hi'), routes })

describe('account routes', () => {
  it.effect("the owner's executor: a spent first account moves on to the same model on the next account", () =>
    Effect.gen(function* () {
      const provider = byAccount({ [mathias]: 'quota', [alex]: 'from alex' })
      const kernel = yield* modelsKernel([provider.plugin])
      const parts = yield* collect(kernel, routed({ model: flash, account: mathias }, { model: flash, account: alex }))
      assert.strictEqual(textOf(parts), 'from alex')
      assert.deepStrictEqual(provider.seen, [`${flash}@${mathias}`, `${flash}@${alex}`])
    }),
  )

  it.effect('any account: every usable account in turn, so a rate limit on one moves to the next', () =>
    Effect.gen(function* () {
      const provider = byAccount({ [mathias]: 'rate-limited', [alex]: 'from alex' })
      const kernel = yield* modelsKernel([provider.plugin], paying)
      assert.strictEqual(textOf(yield* collect(kernel, routed({ model: flash }))), 'from alex')
      assert.deepStrictEqual(provider.seen, [`${flash}@${mathias}`, `${flash}@${alex}`])
    }),
  )

  it.effect('plans one account first then any other, these best first, and skips an account this install lacks', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([byAccount({}).plugin], paying)
      const plan = (...routes: ReadonlyArray<ModelRoute>) =>
        Effect.map(kernel.invoke(modelsRoutes, { routes }), result => ({
          attempts: result.attempts.map(each => `${each.model}@${each.account ?? 'any'}`),
          skipped: result.skipped.map(each => `${each.account}: ${each.reason}`),
        }))
      assert.deepStrictEqual(yield* plan({ model: flash, account: { ids: [alex], rest: 'any' } }), {
        attempts: [`${flash}@${alex}`, `${flash}@${mathias}`, `${flash}@${bob}`],
        skipped: [],
      })
      assert.deepStrictEqual(yield* plan({ model: flash, account: { ids: [bob, mathias], order: 'best' } }), {
        attempts: [`${flash}@${mathias}`, `${flash}@${bob}`],
        skipped: [],
      })
      assert.deepStrictEqual(yield* plan({ model: flash, account: { ids: ['go_ghost', alex] } }), {
        attempts: [`${flash}@${alex}`],
        skipped: ['go_ghost: not on this installation'],
      })
      // Each (model, account) pair once: the second route adds nothing the first did not already try.
      assert.deepStrictEqual((yield* plan({ model: flash }, { model: flash, account: alex }, { model: glm, account: alex })).attempts, [
        `${flash}@${mathias}`,
        `${flash}@${alex}`,
        `${flash}@${bob}`,
        `${glm}@${alex}`,
      ])
    }),
  )

  it.effect('an account refused once is not asked again for a later model in the same call', () =>
    Effect.gen(function* () {
      const provider = byAccount({ [mathias]: 'quota', [`${glm}@${alex}`]: 'glm on alex' })
      const kernel = yield* modelsKernel([provider.plugin], paying)
      const parts = yield* collect(kernel, routed({ model: flash, account: mathias }, { model: glm, account: mathias }, { model: glm, account: alex }))
      assert.strictEqual(textOf(parts), 'glm on alex')
      assert.deepStrictEqual(provider.seen, [`${flash}@${mathias}`, `${glm}@${alex}`])
    }),
  )

  it.effect('a models.fallbacks chain names the account paying for its next entry', () =>
    Effect.gen(function* () {
      const provider = byAccount({ [`${flash}@${mathias}`]: 'rate-limited', [`${glm}@${bob}`]: 'glm on bob' })
      const kernel = yield* modelsKernel([provider.plugin], {
        ...paying,
        fallbacks: [
          [
            { model: flash, account: mathias },
            { model: glm, account: bob },
          ],
        ],
      })
      assert.strictEqual(textOf(yield* collect(kernel, ask(flash, 'hi'))), 'glm on bob')
      assert.deepStrictEqual(provider.seen, [`${flash}@${mathias}`, `${glm}@${bob}`])
    }),
  )
})
