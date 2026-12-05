import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { Effect, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { priceTagPlugin } from '@maocode/price-tag'
import { priceTagBuiltin } from '../src/builtin.ts'
import { chipText } from '../src/chip-text.ts'
import { usageQuote } from '../src/contracts.ts'
import { ProviderRules } from '../src/provider-rules.ts'
import { assumedCalls, assumedOutput, type QuoteFacts, quoteTurn } from '../src/quote.ts'

/**
 * The price tag's quote (`usage.quote`): the math on fixed prices and quota readings, the chip's line with `?` for what is
 * not known, and the operation in a kernel where the plugins it reads answer, or are all off.
 */

/** $3 in, $15 out, $0.30 cached, per million tokens: an Anthropic Sonnet-class price. */
const price = { inputPerMillion: 3_000_000, outputPerMillion: 15_000_000, cachedInputPerMillion: 300_000 }

const facts: QuoteFacts = {
  model: 'anthropic/claude-sonnet-4-5',
  contextTokens: 40_000,
  images: [],
  cache: { rule: ProviderRules.cacheRuleOf('anthropic/claude-sonnet-4-5'), state: 'warm' },
  compaction: null,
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
    assert.deepStrictEqual(quote.basis, {
      promptTokens: 40_100,
      calls: { low: 1, high: 2 },
      outputPerCall: { low: 500, high: 1_500 },
      assumed: false,
      cache: 'warm',
      imageTokens: { low: 0, high: 0 },
      compacts: false,
    })
    assert.deepStrictEqual(quote.tokens, { low: 40_600, high: 83_200 })
    // Warm: the 40,000 tokens the last call sent are read at $0.30, the 100 draft tokens written at 1.25 × $3.
    // Low: 0.012 + 0.000375 + 500 out × $15 (0.0075) = $0.019875.
    // High: 0.012 + 0.000375 + 0.0225, then a second call reading 40,100 (0.01203), writing the 1,500 output (0.005625)
    // and writing 1,500 more (0.0225) = $0.07503.
    assert.deepStrictEqual(quote.costMicros, { low: 19_875, high: 75_030 })
    // The window took 30 % for 3M tokens: 0.00001 % per token.
    // 30 % in 60 % of the window ends it at 50 %, plus this turn's 0.8.
    assert.deepStrictEqual(quote.quota, { account: 'claude-1', window: '5h', usedPercent: 30, share: { low: 0.4, high: 0.8 }, projectedPercent: 51 })
    assert.isNull(quote.warn)
    // Every figure is an estimate and says so with `~`; a `<` bound already does.
    assert.strictEqual(chipText({ model: 'anthropic/claude-sonnet', account: 'claude-1', ...quote }), '~41k–83k tok · ~$0.02–0.08 · <1 % of claude-1')
  })

  it('multiplies tokens, cost and share by a Best-of fan-out', () => {
    const one = quoteTurn(facts)
    const three = quoteTurn({ ...facts, fanout: 3 })
    assert.strictEqual(three.fanout, 3)
    assert.deepStrictEqual(three.tokens, { low: one.tokens.low * 3, high: one.tokens.high * 3 })
    assert.deepStrictEqual(three.costMicros, { low: 59_625, high: 225_090 })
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

    const budgeted = quoteTurn({ ...facts, window: null, budgets: [{ id: 'daily', metric: 'costMicros', spent: 750_000, limit: 1_000_000 }] })
    assert.deepStrictEqual(budgeted.budgets, [{ id: 'daily', percentAfter: 83 }])
    assert.strictEqual(budgeted.warn, 'This turn could take budget daily to 83 %.')

    const roomy = quoteTurn({ ...facts, budgets: [{ id: 'daily', metric: 'costMicros', spent: 100_000, limit: 1_000_000 }] })
    assert.deepStrictEqual(roomy.budgets, [{ id: 'daily', percentAfter: 18 }])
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

describe('price-tag provider rules', () => {
  const minute = 60_000

  it('reads the cache state from the age of the last call against each provider documented lifetime', () => {
    const anthropic = ProviderRules.cacheRuleOf('anthropic/claude-sonnet-4-5')
    assert.deepStrictEqual(
      [4, 6].map(minutes => ProviderRules.cacheStateOf(anthropic, minutes * minute)),
      ['warm', 'cold'],
    )
    assert.strictEqual(ProviderRules.cacheRuleOf('anthropic/claude-sonnet-4-5', '1h')?.writeMultiplier, 2)
    assert.strictEqual(ProviderRules.cacheStateOf(ProviderRules.cacheRuleOf('anthropic/claude-sonnet-4-5', '1h'), 50 * minute), 'warm')
    const deepSeek = ProviderRules.cacheRuleOf('opencode-go/deepseek-v4.1-flash')
    assert.deepStrictEqual(
      [30 * minute, 120 * minute, 4 * 24 * 60 * minute].map(age => ProviderRules.cacheStateOf(deepSeek, age)),
      ['warm', 'unknown', 'cold'],
    )
    // OpenAI: GPT-5.6+ keeps at least 30 minutes and charges writes; earlier models 5 to 10 minutes and free writes.
    assert.deepStrictEqual(
      [ProviderRules.cacheRuleOf('openai/gpt-6-astra')?.writeMultiplier, ProviderRules.cacheRuleOf('openai/gpt-5.5')?.writeMultiplier],
      [1.25, 1],
    )
    assert.strictEqual(ProviderRules.cacheStateOf(ProviderRules.cacheRuleOf('openai/gpt-5.5'), 20 * minute), 'unknown')
    assert.strictEqual(ProviderRules.cacheStateOf(null, null), 'cold')
    assert.strictEqual(ProviderRules.cacheStateOf(null, minute), 'unknown')
  })

  it('counts image tokens with each provider formula, matching the examples their docs print', () => {
    const tokens = (model: string, sizes: ReadonlyArray<readonly [number, number]>) =>
      sizes.map(([width, height]) => ProviderRules.imageTokensOf(model, { width, height }))
    // Anthropic's vision page: standard tier, then high-resolution tier (Claude 4.7 and later).
    assert.deepStrictEqual(
      tokens('anthropic/claude-sonnet-4-5', [
        [200, 200],
        [1000, 1000],
        [1920, 1080],
        [2000, 1500],
        [3840, 2160],
      ]),
      [64, 1_296, 1_560, 1_564, 1_560],
    )
    assert.deepStrictEqual(
      tokens('anthropic/claude-opus-4-7', [
        [1920, 1080],
        [2000, 1500],
        [3840, 2160],
      ]),
      [2_691, 3_888, 4_784],
    )
    // DeepSeek: a 2000\u00d72000 and a 5000\u00d75000 image take the same 1,024; a small one is scaled up to ~544\u00d7544.
    assert.deepStrictEqual(
      tokens('opencode-go/deepseek-v4.1-flash', [
        [2000, 2000],
        [5000, 5000],
        [100, 100],
      ]),
      [1_024, 1_024, 180],
    )
    // OpenAI's patch examples for gpt-6-astra at detail high, and the classic gpt-4o tile example.
    assert.deepStrictEqual(
      tokens('openai/gpt-6-astra', [
        [1024, 1024],
        [2048, 2048],
        [4096, 512],
      ]),
      [1_229, 3_000, 2_458],
    )
    assert.deepStrictEqual(tokens('openai/gpt-4o', [[1024, 1024]]), [765])
  })

  it('prices a cold cache as a full write, an unknown one both ways, and a free-write provider at the input price', () => {
    const cold = quoteTurn({ ...facts, cache: { ...facts.cache, state: 'cold' } })
    // Low: 40,100 written at $3.75 (0.150375) + 500 out (0.0075). High: + 1,500 out, then the warm second call (0.040155).
    assert.deepStrictEqual(cold.costMicros, { low: 157_875, high: 213_030 })
    const unknown = quoteTurn({ ...facts, cache: { ...facts.cache, state: 'unknown' } })
    assert.deepStrictEqual(unknown.costMicros, { low: 19_875, high: 213_030 })

    const deepSeek = {
      ...facts,
      model: 'opencode-go/deepseek-v4.1-flash',
      price: { inputPerMillion: 150_000, outputPerMillion: 600_000, cachedInputPerMillion: 3_000 },
      turns: 1,
      calls: 1,
      outputPerCall: [1_000],
    }
    // Warm: 40,000 cached (120 \u00b5$) + 100 uncached (15) + 1,000 out (600). Cold: 40,100 at $0.15 (6,015) + 600.
    const warm = quoteTurn({ ...deepSeek, cache: { rule: ProviderRules.cacheRuleOf(deepSeek.model), state: 'warm' } })
    const coldDeepSeek = quoteTurn({ ...deepSeek, cache: { rule: ProviderRules.cacheRuleOf(deepSeek.model), state: 'cold' } })
    assert.deepStrictEqual(
      [warm.costMicros, coldDeepSeek.costMicros],
      [
        { low: 744, high: 744 },
        { low: 6_615, high: 6_615 },
      ],
    )
  })

  it('adds the images to the prompt and, past the compaction threshold, a summary call and a cold cache', () => {
    const withImages = quoteTurn({ ...facts, images: [{ width: 1000, height: 1000 }, null] })
    // 1,296 for the known size; 1 to 1,568 for the one whose size could not be read.
    assert.deepStrictEqual(withImages.basis.imageTokens, { low: 1_297, high: 2_864 })
    assert.strictEqual(withImages.basis.promptTokens, 42_964)

    const compacting = quoteTurn({
      ...facts,
      turns: 1,
      calls: 1,
      outputPerCall: [500],
      compaction: { enabled: true, compactAt: 30_000, summarizeTokens: 30_000 },
    })
    assert.isTrue(compacting.basis.compacts)
    // The summary replaces 30,000 tokens with 1,000 to 4,000: the call sends 11,100 to 14,100, all of it new to the cache.
    assert.strictEqual(compacting.basis.promptTokens, 14_100)
    assert.deepStrictEqual(compacting.tokens, { low: 42_600, high: 48_600 })
    // Low: summary 30,000 in at $3 + 1,000 out at $15 (0.105), then 11,100 written at $3.75 + 500 out (0.049125).
    // High: summary 0.09 + 4,000 out (0.15), then 14,100 written (0.052875) + 500 out (0.0075).
    assert.deepStrictEqual(compacting.costMicros, { low: 154_125, high: 210_375 })
    const off = quoteTurn({ ...facts, compaction: { enabled: false, compactAt: 30_000, summarizeTokens: 30_000 } })
    assert.isFalse(off.basis.compacts)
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

/** An operation answering by its input. */
const answeringBy = (id: string, answer: (input: Readonly<Record<string, Schema.Json>>) => Schema.Json) => {
  const operation = defineOperation({ id, kind: 'query', description: id, input: Schema.Record(Schema.String, Schema.Json), output: Schema.Json })
  return definePlugin({
    id: `fixture-${id}`,
    version: '1.0.0',
    operations: [operation],
    setup: Effect.succeed([contribute(operation).impl({ name: 'fixed', strength: 'default', run: input => Effect.succeed(answer(input)) })]),
  })
}

/** `agent.context`'s answer in its owner's shape, with one user message carrying the images. */
const contextAnswer = (input: { used: number; images: ReadonlyArray<string> }): Schema.Json => ({
  model: 'anthropic/claude-sonnet-4-5',
  messages: [{ role: 'user', attachments: input.images.map(uri => ({ _tag: 'Ref', uri, mediaType: 'image/png' })) }],
  window: { used: input.used + input.images.length * 30, compactAt: 160_000 },
  breakdown: [{ section: 'attachments', tokens: input.images.length * 30 }],
  compaction: { enabled: true, summarize: { tokens: 0 } },
})

/** The first 24 bytes of a PNG, enough for its header to declare a size. */
const pngHeader = (width: number, height: number) => {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return btoa(String.fromCharCode(...bytes))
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
        answering('agent.context', contextAnswer({ used: 40_000, images: [] })),
        answering('usage.thread', { turns: 4, steps: 8, tokens: 0, cacheHit: null, costMicros: 0 }),
        answering('usage.report', {
          groups: [
            { calls: 2, inputTokens: 2_000_000, outputTokens: 1_000 },
            { calls: 1, inputTokens: 1_000_000, outputTokens: 1_500 },
          ],
        }),
        answering('models.list', [{ id: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', available: true, price }]),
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
      assert.deepStrictEqual([quote.model, quote.account], ['anthropic/claude-sonnet-4-5', 'claude-1'])
      assert.deepStrictEqual(quote.basis, {
        promptTokens: 40_100,
        calls: { low: 1, high: 2 },
        outputPerCall: { low: 500, high: 1_500 },
        assumed: false,
        cache: 'cold',
        imageTokens: { low: 0, high: 0 },
        compacts: false,
      })
      // No call recorded on the thread: the cache is cold, the whole prompt a write.
      assert.deepStrictEqual(quote.costMicros, { low: 157_875, high: 213_030 })
      // The test clock stands at 0, an hour before both windows reset. The shortest plan window, calibrated on the 3,002,500 tokens recorded on the account since it opened.
      assert.strictEqual(quote.quota?.window, '5h')
      assert.deepStrictEqual(quote.quota?.share, { low: 0.4, high: 0.8 })
      // Four of its five hours gone, 30 % used: it ends near 38 %, plus this turn.
      assert.strictEqual(quote.quota?.projectedPercent, 38)
    }).pipe(Effect.scoped),
  )

  it.effect('reads the cache warm, then cold, as the clock passes the last call by more than 5 minutes, and sizes stored images', () =>
    Effect.gen(function* () {
      const loaded = yield* loadPriceTag
      const kernel = yield* makeKernel([
        uiBase,
        ...loaded,
        answering('agent.context', contextAnswer({ used: 40_000, images: ['artifact:abc12345', 'artifact:gone0000'] })),
        answering('usage.threadRoutes', {
          routes: [
            { model: 'anthropic/claude-sonnet-4-5', lastAt: 1_000 },
            { model: 'openai/gpt-5.5', lastAt: 999_999 },
          ],
        }),
        answeringBy('artifacts.get', input => (input['id'] === 'abc12345' ? { base64: pngHeader(1000, 1000) } : { base64: null })),
        answering('models.list', [{ id: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', available: true, price }]),
      ])
      const quoteNow = kernel.invoke(usageQuote, { thread: 't1' })
      yield* TestClock.adjust('4 minutes')
      const warm = yield* quoteNow
      assert.strictEqual(warm.basis.cache, 'warm')
      // A 1000×1000 PNG takes 1,296 tokens; the image the store no longer holds, 1 to 1,568.
      assert.deepStrictEqual(warm.basis.imageTokens, { low: 1_297, high: 2_864 })
      yield* TestClock.adjust('2 minutes')
      assert.strictEqual((yield* quoteNow).basis.cache, 'cold')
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
