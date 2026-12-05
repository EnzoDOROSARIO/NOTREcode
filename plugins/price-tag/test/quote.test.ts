import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { Effect, Schema } from 'effect'
import { priceTagPlugin } from '@maocode/price-tag'
import { priceTagBuiltin } from '../src/builtin.ts'
import { chipText } from '../src/chip-text.ts'
import { usageQuote } from '../src/contracts.ts'
import { assumedCalls, assumedOutput, type QuoteFacts, quoteTurn } from '../src/quote.ts'

/**
 * The price tag's quote (`usage.quote`): the math on fixed prices and quota readings, the chip's line with `?` for what is
 * not known, and the operation in a kernel where the plugins it reads answer, or are all off.
 */

/** $3 in, $15 out, $0.30 cached, per million tokens: an Anthropic Sonnet-class price. */
const price = { inputPerMillion: 3_000_000, outputPerMillion: 15_000_000, cachedInputPerMillion: 300_000 }

const facts: QuoteFacts = {
  contextTokens: 40_000,
  cachedPrefixTokens: 10_000,
  draftChars: 400,
  turns: 4,
  calls: 8,
  outputPerCall: [500, 1_500],
  price,
  window: { account: 'claude-1', label: '5h', usedPercent: 30, tokensInWindow: 3_000_000, elapsed: 0.6 },
  budgets: [],
  fanout: 1,
}

describe('price-tag quote', () => {
  it('prices the next turn from the prompt, the thread calls per turn and its output range', () => {
    const quote = quoteTurn(facts)
    // 40,000 context + 100 draft tokens; two calls per turn recorded, so one to two calls.
    assert.deepStrictEqual(quote.basis, { promptTokens: 40_100, calls: { low: 1, high: 2 }, outputPerCall: { low: 500, high: 1_500 }, assumed: false })
    assert.deepStrictEqual(quote.tokens, { low: 40_600, high: 83_200 })
    // Low: 30,100 uncached × $3 + 10,000 cached × $0.30 + 500 out × $15 = 0.0903 + 0.003 + 0.0075 = $0.1008.
    // High: + a second call re-sending 40,100 cached (0.01203) and 2 × 1,500 out (0.045) = $0.15033.
    assert.deepStrictEqual(quote.costMicros, { low: 100_800, high: 150_330 })
    // The window took 30 % for 3M tokens: 0.00001 % per token.
    // 30 % in 60 % of the window ends it at 50 %, plus this turn's 0.8.
    assert.deepStrictEqual(quote.quota, { account: 'claude-1', window: '5h', usedPercent: 30, share: { low: 0.4, high: 0.8 }, projectedPercent: 51 })
    assert.isNull(quote.warn)
    // Every figure is an estimate and says so with `~`; a `<` bound already does.
    assert.strictEqual(chipText({ model: 'anthropic/claude-sonnet', account: 'claude-1', ...quote }), '~41k–83k tok · ~$0.10–0.15 · <1 % of claude-1')
  })

  it('multiplies tokens, cost and share by a Best-of fan-out', () => {
    const one = quoteTurn(facts)
    const three = quoteTurn({ ...facts, fanout: 3 })
    assert.strictEqual(three.fanout, 3)
    assert.deepStrictEqual(three.tokens, { low: one.tokens.low * 3, high: one.tokens.high * 3 })
    assert.deepStrictEqual(three.costMicros, { low: 302_400, high: 450_990 })
    assert.match(chipText({ model: null, account: null, ...three }), /^×3 /u)
  })

  it('warns when the window would end past 100 % at this pace, not when one turn takes half of it, and past a budget 80 % mark', () => {
    // The window took 5 % for 7,000 tokens: an 83k-token turn could take 59 % of it, yet the window ends near 65 %.
    const big = quoteTurn({ ...facts, window: { account: 'claude-1', label: '5h', usedPercent: 5, tokensInWindow: 7_000, elapsed: 0.9 } })
    assert.deepStrictEqual(big.quota?.share, { low: 29, high: 59.4 })
    assert.strictEqual(big.quota?.projectedPercent, 65)
    assert.isNull(big.warn)

    // 60 % gone in half the window: at this pace it ends at 120 %, whatever this turn adds.
    const pace = quoteTurn({ ...facts, window: { account: 'claude-1', label: '5h', usedPercent: 60, tokensInWindow: 30_000_000, elapsed: 0.5 } })
    assert.strictEqual(pace.quota?.projectedPercent, 120)
    assert.strictEqual(pace.warn, "This turn could take claude-1's 5h window to ~120 % by its reset.")

    // A window whose start is unknown projects what it holds now plus this turn.
    const unknown = quoteTurn({ ...facts, window: { account: 'claude-1', label: '5h', usedPercent: 97, tokensInWindow: 3_000_000, elapsed: null } })
    assert.strictEqual(unknown.quota?.projectedPercent, 100)
    assert.isNull(unknown.warn)

    const budgeted = quoteTurn({ ...facts, window: null, budgets: [{ id: 'daily', metric: 'costMicros', spent: 700_000, limit: 1_000_000 }] })
    assert.deepStrictEqual(budgeted.budgets, [{ id: 'daily', percentAfter: 85 }])
    assert.strictEqual(budgeted.warn, 'This turn could take budget daily to 85 %.')

    const roomy = quoteTurn({ ...facts, budgets: [{ id: 'daily', metric: 'costMicros', spent: 100_000, limit: 1_000_000 }] })
    assert.deepStrictEqual(roomy.budgets, [{ id: 'daily', percentAfter: 25 }])
    assert.isNull(roomy.warn)
  })

  it('reads ? for an unknown price or share, never 0, and assumes a range before the first turn', () => {
    const quote = quoteTurn({
      ...facts,
      turns: 0,
      calls: 0,
      outputPerCall: [],
      price: null,
      window: { account: 'codex-1', label: 'session', usedPercent: 12, tokensInWindow: null, elapsed: null },
    })
    assert.isNull(quote.costMicros)
    assert.isNull(quote.quota?.share)
    assert.deepStrictEqual([quote.basis.calls, quote.basis.outputPerCall, quote.basis.assumed], [assumedCalls, assumedOutput, true])
    assert.strictEqual(chipText({ model: null, account: 'codex-1', ...quote }), '~40k–126k tok · $? · ? % of codex-1')
  })
})

/** The operations the quote reads, by their ids, each answering fixed figures in its owner's shape. */
const answering = (id: string, answer: Schema.Json) => {
  const operation = defineOperation({ id, kind: 'query', description: id, input: Schema.Record(Schema.String, Schema.Json), output: Schema.Json })
  return definePlugin({
    id: `fixture-${id}`,
    version: '1.0.0',
    operations: [operation],
    setup: Effect.succeed([contribute(operation).impl({ name: 'fixed', strength: 'default', run: () => Effect.succeed(answer) })]),
  })
}

const uiBase = definePlugin({
  id: 'ui-base',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const loadPriceTag = Effect.promise(() => priceTagBuiltin.load())

describe('usage.quote in a kernel', () => {
  it.effect('reads the context, the history, the price, the window and the budgets through their operations', () =>
    Effect.gen(function* () {
      assert.isFalse(priceTagBuiltin.enabledByDefault)
      const loaded = yield* loadPriceTag
      const kernel = yield* makeKernel([
        uiBase,
        ...loaded,
        answering('agent.context', { model: 'anthropic/claude-sonnet', window: { used: 40_000 }, prefix: { tokens: 10_000 }, cache: { cachedTokens: 5 } }),
        answering('usage.thread', { turns: 4, steps: 8, tokens: 0, cacheHit: null, costMicros: 0 }),
        answering('usage.report', {
          groups: [
            { calls: 2, inputTokens: 2_000_000, outputTokens: 1_000 },
            { calls: 1, inputTokens: 1_000_000, outputTokens: 1_500 },
          ],
        }),
        answering('models.list', [{ id: 'anthropic/claude-sonnet', provider: 'anthropic', available: true, price }]),
        answering('models.account', { id: 'claude-1' }),
        answering('accounts.list', [
          {
            account: { id: 'claude-1' },
            quota: {
              windows: [
                { label: 'Weekly', kind: 'weekly', usedPercent: 10, resetsAt: 3_600_000, windowMinutes: 10_080 },
                { label: '5h', kind: 'session', usedPercent: 30, resetsAt: 3_600_000, windowMinutes: 300 },
              ],
            },
          },
        ]),
        answering('budgets.status', []),
      ])
      const quote = yield* kernel.invoke(usageQuote, { thread: 't1', draftChars: 400 })
      assert.deepStrictEqual([quote.model, quote.account], ['anthropic/claude-sonnet', 'claude-1'])
      assert.deepStrictEqual(quote.basis, { promptTokens: 40_100, calls: { low: 1, high: 2 }, outputPerCall: { low: 500, high: 1_500 }, assumed: false })
      assert.deepStrictEqual(quote.costMicros, { low: 100_800, high: 150_330 })
      // The test clock stands at 0, an hour before both windows reset. The shortest plan window, calibrated on the 3,002,500 tokens recorded on the account since it opened.
      assert.strictEqual(quote.quota?.window, '5h')
      assert.deepStrictEqual(quote.quota?.share, { low: 0.4, high: 0.8 })
      // Four of its five hours gone, 30 % used: it ends near 38 %, plus this turn.
      assert.strictEqual(quote.quota?.projectedPercent, 38)
    }).pipe(Effect.scoped),
  )

  it.effect('still answers with every plugin it reads off: no price, no window, assumed ranges', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([uiBase, priceTagPlugin()])
      const quote = yield* kernel.invoke(usageQuote, { thread: 't1', model: 'anthropic/claude-sonnet' })
      assert.deepStrictEqual([quote.costMicros, quote.quota, quote.warn, quote.basis.assumed], [null, null, null, true])
      assert.strictEqual(chipText(quote), '~200–6k tok · $?')
    }).pipe(Effect.scoped),
  )
})
