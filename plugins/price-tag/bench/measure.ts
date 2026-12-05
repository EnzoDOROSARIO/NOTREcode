import * as NodeServices from '@effect/platform-node/NodeServices'
import { imageSizeOf } from '@maocode/artifacts/image-size'
import { Config, Effect, FileSystem, Path, Redacted, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { type ImageSize, ProviderRules } from '../src/provider-rules.ts'
import { quoteTurn, type QuotePrice } from '../src/quote.ts'

/**
 * Quotes against provider-reported usage on real calls: DeepSeek V4.1 Flash through the OpenCode Go gateway, one
 * conversation of cold, warm, three-image and cold-again turns. Each turn is quoted first, exactly as `usage.quote`
 * would (4 characters a token, cache state from the last call's age, images by the provider's formula), then sent; the
 * error compares the quote with the same price applied to the tokens the provider reported.
 * Run: `OPENCODE_GO_API_KEY=… OPENCODE_GO_OTHER_API_KEY=… node plugins/price-tag/bench/measure.ts` (the second key
 * simulates a cold cache by account). Spends at most the budget it prints first.
 */
const model = 'opencode-go/deepseek-v4.1-flash'
const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions'
/** DeepSeek's off-peak list price, which OpenCode Go's catalog uses: $0.15 in, $0.60 out, $0.003 cache hit. */
const price: QuotePrice = { inputPerMillion: 150_000, outputPerMillion: 600_000, cachedInputPerMillion: 3_000 }
const maxOutput = 400
const imagesDir = 'apps/web/artifacts/poc-2026-12-05/price-tag'
const imageFiles = ['02-priced-desktop.png', '03-warning-desktop.png', '02-priced-phone.png']

const Usage = Schema.Struct({
  prompt_tokens: Schema.Number,
  completion_tokens: Schema.Number,
  prompt_cache_hit_tokens: Schema.optionalKey(Schema.Number),
  prompt_tokens_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({ cached_tokens: Schema.optionalKey(Schema.Number) }))),
})
const Completion = Schema.Struct({ choices: Schema.Array(Schema.Struct({ message: Schema.Struct({ content: Schema.NullOr(Schema.String) }) })), usage: Usage })

type Content = string | ReadonlyArray<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
interface Message {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: Content
}

const charsOf = (content: Content) =>
  typeof content === 'string' ? content.length : content.reduce((total, part) => total + (part.type === 'text' ? part.text.length : 0), 0)
const tokensOf = (messages: ReadonlyArray<Message>) => Math.ceil(messages.reduce((total, message) => total + charsOf(message.content), 0) / 4)

/** A long, stable system prompt: big enough for the cache to matter, unique per run so the first call is cold. */
const systemPrompt = (nonce: string) =>
  [
    `Session ${nonce}. You answer in one short sentence.`,
    ...Array.from({ length: 400 }, (_, index) => `Rule ${index}: keep answers brief, precise and polite; never repeat rule ${index}.`),
  ].join('\n')

/** Micro-dollars for the tokens the provider reported, at the same price the quote used. */
const turnCost = (usage: { input: number; cached: number; output: number }) =>
  ((usage.input - usage.cached) * price.inputPerMillion + usage.cached * (price.cachedInputPerMillion ?? 0) + usage.output * price.outputPerMillion) / 1_000_000

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const client = yield* HttpClient.HttpClient
  const keys = { main: yield* Config.Redacted('OPENCODE_GO_API_KEY'), other: yield* Config.Redacted('OPENCODE_GO_OTHER_API_KEY') }
  const images = yield* Effect.forEach(imageFiles, file =>
    Effect.map(fs.readFile(path.join(imagesDir, file)), bytes => ({ size: imageSizeOf(bytes) ?? null, url: `data:image/png;base64,${Base64.encode(bytes)}` })),
  )
  // 8 calls of at most ~12k input and 400 output tokens, priced as cache misses: the ceiling of what this run spends.
  const budget = (8 * (12_000 * price.inputPerMillion + maxOutput * price.outputPerMillion)) / 1_000_000 / 1_000_000
  yield* Effect.log(
    `budget: at most $${budget.toFixed(4)} on ${model} (8 calls); images ${images.map(image => `${image.size?.width}×${image.size?.height}`).join(', ')}`,
  )

  const send = Effect.fn('price-tag measure send')(function* (key: Redacted.Redacted, messages: ReadonlyArray<Message>) {
    const request = HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.bearerToken(Redacted.value(key)),
      HttpClientRequest.setHeader('x-opencode-session', 'price-tag-measure'),
      HttpClientRequest.bodyJsonUnsafe({ model: model.slice(model.indexOf('/') + 1), messages, max_tokens: maxOutput }),
    )
    const response = yield* client.execute(request)
    const body = yield* Schema.decodeUnknownEffect(Completion)(yield* response.json)
    const cached = body.usage.prompt_cache_hit_tokens ?? body.usage.prompt_tokens_details?.cached_tokens ?? 0
    return { reply: body.choices[0]?.message.content ?? '', usage: { input: body.usage.prompt_tokens, cached, output: body.usage.completion_tokens } }
  })

  const rows: Array<Record<string, string | number>> = []
  const outputs: Array<number> = []
  let lastCallAt: number | null = null
  const turn = Effect.fn('price-tag measure turn')(function* (input: {
    label: string
    key: Redacted.Redacted
    history: ReadonlyArray<Message>
    draft: Message
    draftImages?: ReadonlyArray<ImageSize | null>
    sentImages?: ReadonlyArray<ImageSize | null>
    lastCallAt: number | null
  }) {
    const now = Date.now()
    const rule = ProviderRules.cacheRuleOf(model)
    const quote = quoteTurn({
      model,
      contextTokens: tokensOf(input.history),
      images: input.sentImages ?? [],
      draftImages: input.draftImages,
      cache: { rule, state: ProviderRules.cacheStateOf(rule, input.lastCallAt === null ? null : now - input.lastCallAt) },
      compaction: null,
      draftChars: charsOf(input.draft.content),
      turns: outputs.length,
      calls: outputs.length,
      outputPerCall: outputs,
      price,
      window: null,
      budgets: [],
      fanout: 1,
    })
    const sent = yield* send(input.key, [...input.history, input.draft])
    lastCallAt = now
    outputs.push(sent.usage.output)
    const actual = turnCost(sent.usage)
    const low = quote.costMicros?.low ?? 0
    const high = quote.costMicros?.high ?? 0
    const middle = (low + high) / 2
    // The input side alone: what the quote can know before the model writes anything.
    const inputQuote = middle - ((quote.basis.outputPerCall.low + quote.basis.outputPerCall.high) / 2) * (price.outputPerMillion / 1_000_000)
    const inputActual = actual - sent.usage.output * (price.outputPerMillion / 1_000_000)
    rows.push({
      turn: input.label,
      cache: quote.basis.cache,
      promptQuoted: quote.basis.promptTokens,
      promptReported: sent.usage.input,
      cachedReported: sent.usage.cached,
      imageTokens: `${quote.basis.imageTokens.low}–${quote.basis.imageTokens.high}`,
      quoteMicros: `${low}–${high}`,
      actualMicros: Math.round(actual),
      inRange: actual >= low && actual <= high ? 'yes' : 'no',
      errorPercent: Math.round((Math.abs(middle - actual) / actual) * 100),
      inputErrorPercent: Math.round((Math.abs(inputQuote - inputActual) / inputActual) * 100),
    })
    return { ...input.draft, reply: { role: 'assistant' as const, content: sent.reply } }
  })

  const nonce = crypto.randomUUID()
  const system: Message = { role: 'system', content: systemPrompt(nonce) }
  let history: Array<Message> = [system]
  const say = (text: string): Message => ({ role: 'user', content: text })
  for (const [index, text] of ['Name a prime number above 100.', 'Name one more.', 'And a third.'].entries()) {
    const draft = say(text)
    const answered = yield* turn({ label: index === 0 ? 'cold first call' : `warm follow-up ${index}`, key: keys.main, history, draft, lastCallAt })
    history = [...history, draft, answered.reply]
  }
  const sizes = images.map(image => image.size)
  const withImages: Message = {
    role: 'user',
    content: [
      { type: 'text', text: 'What do these three screenshots have in common? One sentence.' },
      ...images.map(image => ({ type: 'image_url' as const, image_url: { url: image.url } })),
    ],
  }
  const imaged = yield* turn({ label: 'three images (new)', key: keys.main, history, draft: withImages, draftImages: sizes, lastCallAt })
  history = [...history, withImages, imaged.reply]
  const after = say('Which one is narrowest?')
  const followed = yield* turn({ label: 'warm after images', key: keys.main, history, draft: after, sentImages: sizes, lastCallAt })
  history = [...history, after, followed.reply]
  // The same prompt from another account: a provider cache scoped by account finds nothing.
  yield* turn({ label: 'same prompt, other account', key: keys.other, history, draft: say('Summarize in five words.'), sentImages: sizes, lastCallAt: null })
  // A conversation whose prefix nobody sent: what a cache past its lifetime looks like.
  const fresh: Array<Message> = [{ role: 'system', content: systemPrompt(crypto.randomUUID()) }]
  yield* turn({ label: 'cold (new prefix)', key: keys.main, history: fresh, draft: say('Name a prime number above 200.'), lastCallAt: null })
  yield* turn({ label: 'warm (same account, after other)', key: keys.main, history, draft: say('Summarize in five words.'), sentImages: sizes, lastCallAt })
  yield* Effect.log(JSON.stringify(rows, null, 2))
  const errors = rows.map(row => Number(row['errorPercent'])).toSorted((left, right) => left - right)
  const inputErrors = rows.map(row => Number(row['inputErrorPercent'])).toSorted((left, right) => left - right)
  const at = (sorted: ReadonlyArray<number>, quantile: number) => sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)]
  yield* Effect.log(
    `${model}: median error ${at(errors, 0.5)} %, p90 ${at(errors, 0.9)} %; input side median ${at(inputErrors, 0.5)} %, p90 ${at(inputErrors, 0.9)} %`,
  )
  yield* Effect.log(`spent: $${rows.reduce((total, row) => total + Number(row['actualMicros']), 0) / 1_000_000}`)
})

await Effect.runPromise(program.pipe(Effect.provide([NodeServices.layer, FetchHttpClient.layer])))
