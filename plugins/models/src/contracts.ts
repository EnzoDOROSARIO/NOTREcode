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

export const UserMessage = Schema.Struct({ role: Schema.Literal('user'), content: Schema.String })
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

export const ModelRequest = Schema.Struct({
  model: ModelId,
  /** Pins the account that pays (an id `models.account` knows). Omitted: `models.account` picks one for the provider. */
  account: Schema.optionalKey(Schema.String),
  system: Schema.optionalKey(Schema.String),
  messages: Schema.Array(ModelMessage),
  tools: Schema.optionalKey(Schema.Array(ToolSpec)),
  reasoningEffort: Schema.optionalKey(ReasoningEffort),
  maxOutputTokens: Schema.optionalKey(PositiveCount),
})
export type ModelRequest = typeof ModelRequest.Type

export const TokenUsage = Schema.Struct({
  /** Every prompt token, cached or not. */
  inputTokens: Count,
  /** The share of `inputTokens` served from the provider's prompt cache. */
  cachedTokens: Count,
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
// audit-justified error-hint: `message` is the recovery path (what to change or do next), scrubbed of secrets
export class ModelError extends Schema.TaggedError<ModelError>()('ModelError', {
  model: Schema.String,
  provider: Schema.String,
  reason: ModelErrorReason,
  /** What to change or do next. */
  message: Schema.String,
  status: Schema.optionalKey(Schema.Int),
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
})
export type Price = typeof Price.Type

export const ModelInfo = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  /** True when an account for the provider is configured, so the model can be called. */
  available: Schema.Boolean,
  /** `null` when neither the provider nor `models.prices` knows it; calls then cost 0 in usage reports. */
  price: Schema.NullOr(Price),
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
  /** Why this one, with the next step when it is a fallback. */
  reason: Schema.String,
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
