import type { ScriptedStep, ScriptedTurn } from '@maocode/models'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'

/** The environment variable that points at a JSON script of model turns, as `mao` uses it. */
export const scriptedModelVariable = 'MAOCODE_SCRIPTED_MODEL'

const Failure = Schema.Literals(['rate-limited', 'overloaded', 'server', 'auth', 'invalid-request'])

const SerializedTurn = Schema.Struct({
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
  fail: Schema.optionalKey(Failure),
  failAfterParts: Schema.optionalKey(Failure),
})
type SerializedTurn = typeof SerializedTurn.Type

const ScriptFile = Schema.Union([Schema.Array(SerializedTurn), Schema.Struct({ turns: Schema.Array(SerializedTurn) })])

type MutableTurn = { -readonly [Key in keyof ScriptedTurn]: ScriptedTurn[Key] }

const toTurn = (turn: SerializedTurn): ScriptedTurn => {
  const converted: MutableTurn = {}
  if (turn.reasoning !== undefined) converted.reasoning = turn.reasoning
  if (turn.text !== undefined) converted.text = turn.text
  if (turn.toolCalls !== undefined) converted.toolCalls = turn.toolCalls
  if (turn.usage !== undefined) converted.usage = turn.usage
  if (turn.fail !== undefined) converted.fail = turn.fail
  if (turn.failAfterParts !== undefined) converted.failAfterParts = turn.failAfterParts
  return converted
}

export class ScriptedScriptInvalid extends Schema.TaggedError<ScriptedScriptInvalid>()('ScriptedScriptInvalid', {
  file: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * Loads the scripted model turns when `MAOCODE_SCRIPTED_MODEL` is set. The provider is a real provider
 * (same decoding, usage and spans), so the dev server exercises the production model path without a key.
 */
export const loadScriptedTurns = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const configured = yield* Config.option(Config.String(scriptedModelVariable))
  const file = Option.getOrUndefined(configured)
  if (file === undefined || file.length === 0) return undefined
  const text = yield* fs.readFileString(file).pipe(
    Effect.mapError(
      () =>
        new ScriptedScriptInvalid({
          file,
          message: `${scriptedModelVariable} points at a file that cannot be read`,
          hint: 'Check the path, or unset MAOCODE_SCRIPTED_MODEL.',
        }),
    ),
  )
  const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ScriptFile))(text).pipe(
    Effect.mapError(
      error =>
        new ScriptedScriptInvalid({
          file,
          message: error.message,
          hint: 'Write a JSON array of turns (or {"turns": [...]}) with text/reasoning/toolCalls fields, or unset MAOCODE_SCRIPTED_MODEL.',
        }),
    ),
  )
  const turns = Schema.is(Schema.Array(SerializedTurn))(decoded) ? decoded : decoded.turns
  return turns.map(toTurn) satisfies ReadonlyArray<ScriptedStep>
})
