import { Duration, Effect, Schema, Stream } from 'effect'
import { AiError, LanguageModel, type Prompt, type Response } from 'effect/ai'
import type { ModelRequest, Price } from './contracts.ts'
import { defineProvider } from './provider.ts'

/* oxlint-disable antislop/no-export-bag -- this module is the scripted-model seam: `mao` and the web dev server both read the script file here (its schema) and map it to a turn, and a provider is exported beside them. */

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

export interface ScriptedOptions {
  /** Provider prefix; models are `<provider>/<name>`. Defaults to `scripted`. */
  readonly provider?: string
  /** Model names to list. Any name under the prefix is served. Defaults to `['default']`. */
  readonly models?: ReadonlyArray<string>
  readonly price?: Price
  readonly turns: ReadonlyArray<ScriptedStep>
  /** Start the script over once every turn was played, instead of failing the next call. Default false. */
  readonly repeat?: boolean
  /** Models under the prefix read images (`models.list` marks them), so image attachments reach the prompt as file parts. Default false. */
  readonly vision?: boolean
  /** Sees the Effect AI prompt each call sends, after attachments were converted: what a real provider would encode. */
  readonly onPrompt?: (prompt: Prompt.Prompt) => void
}

const retryAfterHeader = (seconds: number | undefined) => (seconds === undefined ? {} : { 'retry-after': String(seconds) })

const reasonFor = (turn: ScriptedTurn, failure: ScriptedFailure): AiError.AiErrorReason => {
  switch (failure) {
    case 'rate-limited':
      return new AiError.RateLimitError(turn.retryAfterSeconds === undefined ? {} : { retryAfter: Duration.seconds(turn.retryAfterSeconds) })
    case 'overloaded':
      return new AiError.InternalProviderError({
        description: 'Overloaded',
        http: { response: { status: 529, headers: retryAfterHeader(turn.retryAfterSeconds) } },
      })
    case 'server':
      return new AiError.InternalProviderError({ description: 'Internal server error', http: { response: { status: 500, headers: {} } } })
    case 'auth':
      return new AiError.AuthenticationError({ kind: 'InvalidKey' })
    case 'invalid-request':
      return new AiError.InvalidRequestError({ description: 'scripted invalid request' })
  }
}

const providerError = (turn: ScriptedTurn, failure: ScriptedFailure) =>
  AiError.make({ module: 'ScriptedModels', method: 'streamText', reason: reasonFor(turn, failure) })

const partsOf = (turn: ScriptedTurn, index: number): Array<Response.StreamPartEncoded> => {
  const parts: Array<Response.StreamPartEncoded> = []
  if (turn.reasoning && turn.reasoning.length > 0) {
    parts.push({ type: 'reasoning-start', id: `r${index}` })
    for (const delta of turn.reasoning) parts.push({ type: 'reasoning-delta', id: `r${index}`, delta })
    parts.push({ type: 'reasoning-end', id: `r${index}` })
  }
  if (turn.text && turn.text.length > 0) {
    parts.push({ type: 'text-start', id: `t${index}` })
    for (const delta of turn.text) parts.push({ type: 'text-delta', id: `t${index}`, delta })
    parts.push({ type: 'text-end', id: `t${index}` })
  }
  for (const [position, call] of (turn.toolCalls ?? []).entries())
    parts.push({ type: 'tool-call', id: call.id ?? `call-${index}-${position}`, name: call.name, params: call.params, providerExecuted: false })
  return parts
}

const finishOf = (turn: ScriptedTurn): Response.StreamPartEncoded => ({
  type: 'finish',
  reason: (turn.toolCalls?.length ?? 0) > 0 ? 'tool-calls' : 'stop',
  usage: turn.usage
    ? {
        inputTokens: { total: turn.usage.inputTokens, cacheRead: turn.usage.cachedTokens ?? 0 },
        outputTokens: { total: turn.usage.outputTokens, reasoning: turn.usage.reasoningTokens ?? 0 },
      }
    : { inputTokens: {}, outputTokens: {} },
})

/**
 * A deterministic provider: each call replays the next turn, through the same Effect AI `LanguageModel` path real
 * providers use (encoded stream parts, decoding against the request's tools, usage, error classification). Used by
 * tests and by agent-loop tests; turns are shared by every model under the prefix, in call order.
 */
export const scriptedModels = (options: ScriptedOptions) => {
  const provider = options.provider ?? 'scripted'
  let next = 0
  const take = (request: ModelRequest) =>
    Effect.sync(() => {
      const index = next++
      const step = options.turns[options.repeat === true && options.turns.length > 0 ? index % options.turns.length : index]
      if (step === undefined) return { index, turn: undefined }
      return { index, turn: typeof step === 'function' ? step(request) : step }
    })

  return defineProvider({
    id: provider,
    version: '1.0.0',
    needsAccount: false,
    ...(options.vision === undefined ? {} : { vision: options.vision }),
    catalog: (options.models ?? ['default']).map(name => ({ name, price: options.price })),
    languageModel: call =>
      LanguageModel.make({
        generateText: () =>
          Effect.fail(
            AiError.make({
              module: 'ScriptedModels',
              method: 'generateText',
              reason: new AiError.InvalidUserInputError({ description: 'models.invoke streams; generateText is not scripted' }),
            }),
          ),
        streamText: providerOptions =>
          Stream.unwrap(
            Effect.map(take(call.request), ({ index, turn }) => {
              options.onPrompt?.(providerOptions.prompt)
              if (turn === undefined)
                return Stream.fail(
                  AiError.make({
                    module: 'ScriptedModels',
                    method: 'streamText',
                    reason: new AiError.InvalidUserInputError({ description: `script exhausted after ${index} turns; add a turn for this call` }),
                  }),
                )
              if (turn.fail) return Stream.fail(providerError(turn, turn.fail))
              const parts = Stream.fromIterable(partsOf(turn, index))
              if (turn.failAfterParts) return Stream.concat(parts, Stream.fail(providerError(turn, turn.failAfterParts)))
              return Stream.concat(parts, Stream.make(finishOf(turn)))
            }),
          ),
      }),
  })
}

/** What the offline fallback answers: no model can be reached, so it says how to add one. */
export const offlineReply =
  'No model account is set up yet, so this is the offline fallback answering. Run `mao setup` to adopt a Claude Code, Codex, OpenCode or Copilot login or add an API key, then ask again.'

/**
 * `offline/default`: the model a fresh installation falls back to when no provider is reachable. Every call answers
 * `offlineReply`, free and without a network, so a first thread works and tells the user how to add a real model.
 */
export const offlineModels = () => scriptedModels({ provider: 'offline', turns: [{ text: [offlineReply] }], repeat: true })
