/* oxlint-disable antislop/no-export-bag -- this module is the models contract seam: every consumer (the agent loop, budgets, codemode, the SDK) reads the operation contracts and the pure `providerOf`/`modelNameOf`/`toTurn` mappers from it, and a boot must read the settings Schema and the scripted-turn format from here rather than from the plugin package whose root carries the whole runtime. */
import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0))

/** `provider/model`, e.g. `anthropic/claude-opus-4`, `deepseek/deepseek-chat`, `openrouter/qwen/qwen3-coder`. */
export const ModelId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*\/.+$/))
export type ModelId = typeof ModelId.Type

/** The provider is everything before the first `/`; it is the `matchKey` providers contribute their `impl` under. */
export const providerOf = (model: string): string => model.slice(0, Math.max(0, model.indexOf('/')))
/** The provider's own model name: everything after the first `/`. */
export const modelNameOf = (model: string): string => model.slice(model.indexOf('/') + 1)

export const TextContent = Schema.TaggedStruct('Text', { text: Schema.String })
export const ReasoningContent = Schema.TaggedStruct('Reasoning', { text: Schema.String })
export const ToolCallContent = Schema.TaggedStruct('ToolCall', { id: Schema.String, name: Schema.String, params: Schema.Json })
export const ToolResultContent = Schema.TaggedStruct('ToolResult', {
  id: Schema.String,
  name: Schema.String,
  result: Schema.Json,
  isError: Schema.Boolean,
})

/** File bytes for the model, base64 without a `data:` prefix. Images (and PDFs) reach vision models; others get a description. */
export const FileAttachment = Schema.TaggedStruct('File', { mediaType: Schema.String, data: Schema.String, name: Schema.optionalKey(Schema.String) })
/** A stored file by URI (`artifact:sha256:…`), resolved before the call by the plugin that owns the scheme; a provider describes an unresolved one. */
export const RefAttachment = Schema.TaggedStruct('Ref', {
  uri: Schema.String,
  mediaType: Schema.String,
  name: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Schema.Int),
})
export const UserAttachment = Schema.Union([FileAttachment, RefAttachment])
export type UserAttachment = typeof UserAttachment.Type

/** `content` is the text; `attachments` (optional) follow it in the same user turn. */
export const UserMessage = Schema.Struct({
  role: Schema.Literal('user'),
  content: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(UserAttachment)),
})
export const AssistantMessage = Schema.Struct({
  role: Schema.Literal('assistant'),
  content: Schema.Array(Schema.Union([TextContent, ReasoningContent, ToolCallContent])),
})
export const ToolMessage = Schema.Struct({ role: Schema.Literal('tool'), content: Schema.Array(ToolResultContent) })

export const ModelMessage = Schema.Union([UserMessage, AssistantMessage, ToolMessage])
export type ModelMessage = typeof ModelMessage.Type

/** A tool the model may call. Parameters cross as JSON Schema, so any operation's input schema can be offered. */
export const ToolSpec = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/)),
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.Record(Schema.String, Schema.Json),
})
export type ToolSpec = typeof ToolSpec.Type

export const ReasoningEffort = Schema.Literals(['low', 'medium', 'high'])
export type ReasoningEffort = typeof ReasoningEffort.Type

export const Account = Schema.Struct({
  id: Schema.String,
  /** The provider prefix of the models this account pays for: `anthropic`, `openai`, `deepseek`, `openrouter`, … */
  provider: Schema.String,
  /** A `secret:ALIAS` reference, resolved by the `Secrets` service on use. Never the key itself. */
  apiKey: Schema.String.check(Schema.isPattern(/^secret:[A-Za-z_][A-Za-z0-9_]*$/)),
  baseUrl: Schema.optionalKey(Schema.String),
})
export type Account = typeof Account.Type

/**
 * The caller's promise that `system` and `tools` are a byte-stable prefix and that `messages` only grow by appending
 * (an agent loop). Providers with explicit cache breakpoints (Anthropic `cache_control`) spend four of them per request,
 * in the order tools → system → messages: the end of the system prompt, then the message before the newest user turn,
 * then the last message. Providers that cache by prefix on their own (OpenAI, DeepSeek) get `key` as a routing hint
 * (`prompt_cache_key`) and `ttl` as a retention (`prompt_cache_retention`) where they accept one. Omitted: no
 * breakpoints, the provider's automatic caching only.
 */
export const PromptCache = Schema.Struct({
  /** Anthropic breakpoint lifetime. `1h` costs 2× base input per write instead of 1.25×; worth it only for long pauses. */
  ttl: Schema.optionalKey(Schema.Literals(['5m', '1h'])),
  /** Stable per conversation (a thread id): requests with one key are routed to the same cache. */
  key: Schema.optionalKey(Schema.String),
})
export type PromptCache = typeof PromptCache.Type

export const ModelRequest = Schema.Struct({
  model: ModelId,
  /** Pins the account that pays (an id `models.account` knows). Omitted: `models.account` picks one for the provider. */
  account: Schema.optionalKey(Schema.String),
  system: Schema.optionalKey(Schema.String),
  messages: Schema.Array(ModelMessage),
  tools: Schema.optionalKey(Schema.Array(ToolSpec)),
  reasoningEffort: Schema.optionalKey(ReasoningEffort),
  maxOutputTokens: Schema.optionalKey(PositiveCount),
  cache: Schema.optionalKey(PromptCache),
})
export type ModelRequest = typeof ModelRequest.Type

export const TokenUsage = Schema.Struct({
  /** Every prompt token, cached or not: uncached + `cachedTokens` + `cacheWriteTokens` when the provider reports all three. */
  inputTokens: Count,
  /** The share of `inputTokens` served from the provider's prompt cache. */
  cachedTokens: Count,
  /** The share of `inputTokens` the provider wrote into its prompt cache on this call (`cache_creation_input_tokens`). */
  cacheWriteTokens: Count,
  outputTokens: Count,
  /** The share of `outputTokens` spent reasoning, when the provider reports it. */
  reasoningTokens: Count,
})
export type TokenUsage = typeof TokenUsage.Type

export const FinishReason = Schema.Literals(['stop', 'length', 'tool-calls', 'content-filter', 'error', 'other'])
export type FinishReason = typeof FinishReason.Type

export const TextDelta = Schema.TaggedStruct('TextDelta', { delta: Schema.String })
export const ReasoningDelta = Schema.TaggedStruct('ReasoningDelta', { delta: Schema.String })
export const ToolCall = Schema.TaggedStruct('ToolCall', { id: Schema.String, name: Schema.String, params: Schema.Json })
export const Finish = Schema.TaggedStruct('Finish', {
  reason: FinishReason,
  /** The model that answered, which differs from the requested one after a fallback. */
  model: Schema.String,
  provider: Schema.String,
  /** The configured account that paid, `null` for providers without accounts. */
  account: Schema.NullOr(Schema.String),
  usage: TokenUsage,
  costMicros: Count,
  /** False when the provider reported no usage and the numbers are estimates. */
  measured: Schema.Boolean,
})
export type Finish = typeof Finish.Type

export const ModelPart = Schema.Union([TextDelta, ReasoningDelta, ToolCall, Finish])
export type ModelPart = typeof ModelPart.Type

export const ModelErrorReason = Schema.Literals([
  'rate-limited',
  'overloaded',
  'server',
  'network',
  'auth',
  'quota',
  'invalid-request',
  'content-policy',
  'invalid-output',
  'missing-account',
  'unknown',
])
export type ModelErrorReason = typeof ModelErrorReason.Type

const retryableReasons: ReadonlySet<ModelErrorReason> = new Set(['rate-limited', 'overloaded', 'server', 'network'])

/** Never carries credentials: messages are built from the provider's error description with every resolved secret scrubbed. */
export class ModelError extends Schema.TaggedError<ModelError>()('ModelError', {
  model: Schema.String,
  provider: Schema.String,
  reason: ModelErrorReason,
  /** What failed, scrubbed of secrets. */
  message: Schema.String,
  /** What to change or do next. */
  hint: Schema.String,
  status: Schema.optionalKey(Schema.Int),
  /** What the provider asked to wait before the next attempt, when it said (a `retry-after` header or a rate-limit reason). */
  retryAfterMillis: Schema.optionalKey(Count),
}) {
  get retryable(): boolean {
    return retryableReasons.has(this.reason)
  }
}

export const Price = Schema.Struct({
  /** Micro-dollars per million tokens. */
  inputPerMillion: Count,
  outputPerMillion: Count,
  /** Defaults to `inputPerMillion` when the provider has no cache discount. */
  cachedInputPerMillion: Schema.optionalKey(Count),
  /**
   * Micro-dollars per million tokens a cache write costs. Defaults to 1.25× `inputPerMillion` (Anthropic's 5-minute
   * lifetime; a 1-hour write costs 2×). Defaulting to the input price would price a warm turn as a cold one.
   */
  cacheWritePerMillion: Schema.optionalKey(Count),
})
export type Price = typeof Price.Type

/**
 * `plugins.builtin.models.config`: what the boot decodes before it loads this plugin, so it lives with the other
 * contracts and not beside the implementation that reads it. A plugin package's root carries its whole runtime; a boot
 * that imported the Schema from there put the plugin in its own import graph, and the chunk it shares with the loader's
 * `import('@maocode/models')` shipped at boot.
 */
export const ModelsSettings = Schema.Struct({
  accounts: Schema.optionalKey(Schema.Array(Account)),
  /** Each chain starts with the model callers ask for; retryable failures move to the next model. */
  fallbacks: Schema.optionalKey(Schema.Array(Schema.NonEmptyArray(ModelId))).annotate({
    description: 'Each chain starts with the model callers ask for; retryable failures move to the next model.',
  }),
  /** Overrides a provider's default price for a model id. */
  prices: Schema.optionalKey(Schema.Record(Schema.String, Price)).annotate({ description: "Overrides a provider's default price for a model id." }),
  reasoningEfforts: Schema.optionalKey(Schema.Record(Schema.String, ReasoningEffort)).annotate({
    description: 'Default reasoning effort per model id (or provider prefix) when a request names none; the exact id wins.',
  }),
  /** Tries per model before falling back; 1 means fall back on the first retryable failure. */
  attemptsPerModel: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Tries per model before falling back; 1 means fall back on the first retryable failure.',
  }),
  /** Where `models.catalog.refresh` reads: the models.dev JSON document. */
  catalog: Schema.optionalKey(Schema.Struct({ url: Schema.optionalKey(Schema.String) })).annotate({
    description: 'Where `models.catalog.refresh` reads: the models.dev JSON document.',
  }),
  /**
   * Retry a rate-limited or overloaded call before giving up. On by default (2 retries, 1 s base, 30 s cap): a 429 that
   * fails outright is worse, and a failed attempt costs no tokens. `retries: 0` turns it off.
   */
  retry: Schema.optionalKey(
    Schema.Struct({
      retries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }))),
      baseDelayMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      maxDelayMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
  ).annotate({
    description:
      'Retry a rate-limited or overloaded call before giving up. On by default (2 retries, 1 s base, 30 s cap): a 429 that fails outright is worse, and a failed attempt costs no tokens. `retries: 0` turns it off.',
  }),
})
export type ModelsSettings = typeof ModelsSettings.Type

/**
 * The scripted-model script file `MAOCODE_SCRIPTED_MODEL` names: the format the CLI and the web dev server read before
 * any plugin loads, so it lives here with the contract, not in the module that also builds the provider from it.
 */
export const ScriptedFailure = Schema.Literals(['rate-limited', 'overloaded', 'server', 'auth', 'invalid-request'])
export type ScriptedFailure = typeof ScriptedFailure.Type

/** One scripted model response. Text and reasoning stream as the given deltas, in this order: reasoning, text, tool calls. */
export interface ScriptedTurn {
  readonly reasoning?: ReadonlyArray<string>
  readonly text?: ReadonlyArray<string>
  readonly toolCalls?: ReadonlyArray<{ readonly id?: string; readonly name: string; readonly params: Schema.Json }>
  /** Reported usage. Omitted means the provider reports none and the numbers are estimates (`measured: false`). */
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedTokens?: number; readonly reasoningTokens?: number }
  /** Fail the call with this provider error instead of answering. */
  readonly fail?: ScriptedFailure
  /** Fail after streaming the parts above, to exercise partial streams. */
  readonly failAfterParts?: ScriptedFailure
  /**
   * What a `rate-limited` or `overloaded` failure says to wait: a `retry-after` the retry wrapper honors (in the
   * `RateLimitError` reason, or as a 529/503 header). Omitted: no wait is asked for.
   */
  readonly retryAfterSeconds?: number
}

/** A turn, or a function of the request for scripts that answer what they were asked (an agent loop's tool results). */
export type ScriptedStep = ScriptedTurn | ((request: ModelRequest) => ScriptedTurn)

/**
 * The JSON form of `ScriptedTurn`: no functions, so a demo or a test can write the script as a file. `mao` and the web
 * dev server both read it, which is why it lives here rather than beside either one.
 */
export const SerializedTurn = Schema.Struct({
  /**
   * A regular expression the conversation's first user message must match for this turn to answer. Turns with a `match`
   * are taken per conversation, in file order, so concurrent agents (a coordinator and its subagents) each replay their
   * own turns whatever order their calls interleave in. Turns without one answer any conversation.
   */
  match: Schema.optionalKey(Schema.String),
  reasoning: Schema.optionalKey(Schema.Array(Schema.String)),
  text: Schema.optionalKey(Schema.Array(Schema.String)),
  toolCalls: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.String),
        name: Schema.String,
        params: Schema.Json,
      }),
    ),
  ),
  usage: Schema.optionalKey(
    Schema.Struct({
      inputTokens: Schema.Int,
      outputTokens: Schema.Int,
      cachedTokens: Schema.optionalKey(Schema.Int),
      reasoningTokens: Schema.optionalKey(Schema.Int),
    }),
  ),
  fail: Schema.optionalKey(ScriptedFailure),
  failAfterParts: Schema.optionalKey(ScriptedFailure),
})
export type SerializedTurn = typeof SerializedTurn.Type

/**
 * Accepts a bare array of turns or `{ "turns": [...], "model": "scripted/alt" }`, so both shapes are natural to write by
 * hand. `model` is the id a turn starts with when it names none; omitted, the provider's default. A reader that resolves
 * models itself (the web dev server takes the agent's) ignores it.
 */
export const ScriptFile = Schema.Union([
  Schema.Array(SerializedTurn),
  Schema.Struct({ turns: Schema.Array(SerializedTurn), model: Schema.optionalKey(Schema.String) }),
])

/** The turn a script file line describes: every field it sets, none it leaves out (a turn reports no usage it omitted). */
export const toTurn = (turn: SerializedTurn): ScriptedTurn => ({
  ...(turn.reasoning === undefined ? {} : { reasoning: turn.reasoning }),
  ...(turn.text === undefined ? {} : { text: turn.text }),
  ...(turn.toolCalls === undefined
    ? {}
    : { toolCalls: turn.toolCalls.map(call => ({ ...(call.id === undefined ? {} : { id: call.id }), name: call.name, params: call.params })) }),
  ...(turn.usage === undefined ? {} : { usage: turn.usage }),
  ...(turn.fail === undefined ? {} : { fail: turn.fail }),
  ...(turn.failAfterParts === undefined ? {} : { failAfterParts: turn.failAfterParts }),
})

/** What one call may take and give back; the model catalog knows it, a hand-written provider catalog usually does not. */
export const ModelLimits = Schema.Struct({
  contextWindow: PositiveCount,
  /** `null` when the catalog lists no output limit for the model. */
  maxOutputTokens: Schema.NullOr(PositiveCount),
})
export type ModelLimits = typeof ModelLimits.Type

export const ModelInfo = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  /** True when an account for the provider is configured, so the model can be called. */
  available: Schema.Boolean,
  /** `null` when neither the provider nor `models.prices` knows it; calls then cost 0 in usage reports. */
  price: Schema.NullOr(Price),
  /** True when the model reads image attachments; others get a text description of each image instead. */
  vision: Schema.optionalKey(Schema.Boolean),
  /** The model's context window, when the model catalog knows it (`models.limits`). */
  contextWindow: Schema.optionalKey(PositiveCount),
  /** The model's maximum output, when the model catalog lists one. */
  maxOutputTokens: Schema.optionalKey(PositiveCount),
})
export type ModelInfo = typeof ModelInfo.Type

export const modelsList = defineOperation({
  id: 'models.list',
  kind: 'query',
  description: 'Language models the installed providers offer, with prices and whether an account is configured for them.',
  input: Schema.Struct({ provider: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(ModelInfo),
})

/**
 * Which configured account pays for a call. The default reads `models.accounts` from the settings (the pinned id, else
 * the first account for the provider); an account plugin (`@maocode/ai-accounts`) contributes a stronger impl that
 * selects among several. Returns references only, never a key.
 */
export const modelsAccount = defineOperation({
  id: 'models.account',
  kind: 'query',
  description: 'The account (id and secret reference, never the key) a model call to a provider runs as.',
  input: Schema.Struct({ provider: Schema.String, model: Schema.String, account: Schema.optionalKey(Schema.String) }),
  output: Schema.NullOr(Account),
  matchKey: input => input.provider,
})

/** The providers that answer without an account or a network: never recommended while a real model is available. */
export const fallbackProviders = ['scripted', 'offline'] as const

export const ModelRecommendation = Schema.Struct({
  /** The cheapest available model, else the scripted or offline fallback. */
  recommended: Schema.String,
  /** `recommended` first, then the other available models cheapest first, then the fallbacks: what a picker offers. */
  choices: Schema.Array(Schema.String),
  /** True when no real model is available and `recommended` is a fallback that replies without a provider. */
  fallback: Schema.Boolean,
  /**
   * True when a turn can answer at all: a real or scripted model, or a signed-in subscription agent (`agents`). False on
   * a fresh install, where only the offline demo answers; setup never calls itself complete before it turns true.
   */
  usable: Schema.Boolean,
  /** Why this one, with the next step when it is a fallback. */
  reason: Schema.String,
  /**
   * Agents that run turns on a signed-in subscription through its official CLI (`codex`, `claude-code`), filled by an
   * account plugin when one is usable and is not the default agent yet. A subscription costs nothing per call, so it is
   * the cheapest usable route: make it `agent-loop.defaultAgent`. Absent without an account plugin.
   */
  agents: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Agents a signed-in subscription could run turns as once their runtime loads (`agent-runtimes`). */
  runtimesMissing: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ModelRecommendation = typeof ModelRecommendation.Type

export const modelsRecommend = defineOperation({
  id: 'models.recommend',
  kind: 'query',
  description:
    'A cheap default model from what is available (an account is configured for it): the lowest input plus output price, priced models first; with none available, the scripted or offline fallback. Reads models.list only.',
  input: Schema.Struct({}),
  output: ModelRecommendation,
})

export const modelsInvoke = defineOperation({
  id: 'models.invoke',
  kind: 'stream',
  description:
    'Call a language model and stream its text, reasoning and tool calls, ending with a Finish part carrying usage and cost. Spends money: runs only when the user or an agent turn asked for it.',
  input: ModelRequest,
  output: ModelPart,
  error: ModelError,
  matchKey: input => providerOf(input.model),
})

export const modelsLimits = defineOperation({
  id: 'models.limits',
  kind: 'query',
  description:
    'Context window and maximum output of a model from the model catalog (models.dev snapshot, or the last models.catalog.refresh). Null when the catalog does not know it.',
  input: Schema.Struct({ model: Schema.String }),
  output: Schema.NullOr(ModelLimits),
})

/** Fails the refresh, never a call: a catalog nothing could read leaves the previous one in place. */
export class CatalogRefreshFailed extends Schema.TaggedError<CatalogRefreshFailed>()('CatalogRefreshFailed', {
  message: Schema.String,
  /** What to change or do next. */
  hint: Schema.String,
}) {}

export const CatalogRefresh = Schema.Struct({
  /** Models the fetched document listed for the known providers. */
  models: Count,
  /** Model entries the document carried that this catalog cannot read. */
  skipped: Count,
  /** When the document was read (epoch milliseconds). */
  fetchedAt: Schema.Int,
  /** Where the rows went: the SQLite database, or memory only without one. */
  source: Schema.String,
})
export type CatalogRefresh = typeof CatalogRefresh.Type

export const modelsCatalogRefresh = defineOperation({
  id: 'models.catalog.refresh',
  kind: 'mutation',
  description:
    'Read the model catalog (models.dev JSON) and remember every context window, maximum output and price it lists, over the bundled snapshot. Fetches over the network; runs only when the user asked.',
  input: Schema.Struct({}),
  output: CatalogRefresh,
  error: CatalogRefreshFailed,
})
