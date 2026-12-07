import { Schema } from 'effect'
import { ModelId, Account, ModelRoute, Price, ReasoningEffort, type ModelRequest } from './contracts.ts'

/**
 * `plugins.builtin.models.config`: what the boot decodes before it loads this plugin, so it lives with the other
 * contracts and not beside the implementation that reads it. A plugin package's root carries its whole runtime; a boot
 * that imported the Schema from there put the plugin in its own import graph, and the chunk it shares with the loader's
 * `import('@maocode/models')` shipped at boot.
 */
export const ModelsSettings = Schema.Struct({
  accounts: Schema.optionalKey(Schema.Array(Account)),
  /**
   * Each chain starts with the model callers ask for; retryable failures move to the next entry. An entry is a model id
   * (any account pays) or a route `{ model, account }` naming who pays: one id, or `{ ids, order, rest }`.
   */
  fallbacks: Schema.optionalKey(Schema.Array(Schema.NonEmptyArray(Schema.Union([ModelId, ModelRoute])))).annotate({
    description:
      'Each chain starts with the model callers ask for; retryable failures move to the next entry. An entry is a model id (any account pays) or { model, account } naming who pays: an account id, or { ids, order: listed|best, rest: stop|any }.',
  }),
  /** Overrides a provider's default price for a model id. */
  prices: Schema.optionalKey(Schema.Record(Schema.String, Price)).annotate({ description: "Overrides a provider's default price for a model id." }),
  /** Whether a model reads images, over its provider's catalog: a catalog that is wrong or a model it does not list. */
  vision: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description:
      "Whether a model id reads images, over its provider's catalog (true: images reach it; false: it gets a notice and the vision.look tool instead).",
  }),
  reasoningEfforts: Schema.optionalKey(Schema.Record(Schema.String, ReasoningEffort)).annotate({
    description: 'Default reasoning effort per model id (or provider prefix) when a request names none; the exact id wins.',
  }),
  /** Tries per model before falling back; 1 means fall back on the first retryable failure. */
  attemptsPerModel: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Tries per model before falling back; 1 means fall back on the first retryable failure.',
  }),
  /**
   * Record how long a provider took to send its first text, reasoning or tool call: `model.first_event.kind` and
   * `model.first_event.elapsed_ms` on the `model call` span, or `model.first_event.outcome` when the answer carried
   * none. Off by default: the span already names the model, and this costs a monotonic read per call.
   */
  firstUsefulEventTiming: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Record how long a provider took to send its first text, reasoning or tool call: model.first_event.kind and model.first_event.elapsed_ms on the model call span, or model.first_event.outcome when the answer carried none. Off by default.',
  }),
  /** Where `models.catalog.refresh` reads: the models.dev JSON document. */
  catalog: Schema.optionalKey(Schema.Struct({ url: Schema.optionalKey(Schema.String) })).annotate({
    description: 'Where `models.catalog.refresh` reads: the models.dev JSON document.',
  }),
  /**
   * Retry a rate-limited or overloaded call before giving up. On by default (6 retries, 2 s base, 30 s cap): a 429 that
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
      'Retry a rate-limited or overloaded call before giving up. On by default (6 retries, 2 s base, 30 s cap): a 429 that fails outright is worse, and a failed attempt costs no tokens. `retries: 0` turns it off.',
  }),
})
export type ModelsSettings = typeof ModelsSettings.Type

/**
 * The scripted-model script file `MAOCODE_SCRIPTED_MODEL` names: the format the CLI and the web dev server read before
 * any plugin loads, so it lives here with the contract, not in the module that also builds the provider from it.
 */
export const ScriptedFailure = Schema.Literals(['rate-limited', 'overloaded', 'server', 'auth', 'quota', 'invalid-request'])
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

/** One tool call a scripted turn makes; `id` is only there when the script set one. */
type ScriptedToolCall = NonNullable<ScriptedTurn['toolCalls']>[number]

/** The turn a script file line describes: every field it sets, none it leaves out (a turn reports no usage it omitted). */
export const toTurn = (turn: SerializedTurn): ScriptedTurn => {
  const built: { -readonly [Key in keyof ScriptedTurn]: ScriptedTurn[Key] } = {}
  if (turn.reasoning !== undefined) built.reasoning = turn.reasoning
  if (turn.text !== undefined) built.text = turn.text
  if (turn.toolCalls !== undefined)
    built.toolCalls = turn.toolCalls.map((call): ScriptedToolCall =>
      call.id === undefined ? { name: call.name, params: call.params } : { id: call.id, name: call.name, params: call.params },
    )
  if (turn.usage !== undefined) built.usage = turn.usage
  if (turn.fail !== undefined) built.fail = turn.fail
  if (turn.failAfterParts !== undefined) built.failAfterParts = turn.failAfterParts
  return built
}
