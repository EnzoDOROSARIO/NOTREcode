import type { ScriptedStep, ScriptedTurn } from '@maocode/models'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'

/** The environment variable that points at a JSON script of model turns. */
export const scriptedModelVariable = 'MAOCODE_SCRIPTED_MODEL'

const Failure = Schema.Literals(['rate-limited', 'overloaded', 'server', 'auth', 'invalid-request'])

/** The JSON form of `ScriptedTurn`: no functions, so a demo or a test can write the script as a file. */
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

/** Accepts a bare array of turns or `{ "turns": [...] }`, so both shapes are natural to write by hand. */
const ScriptFile = Schema.Union([Schema.Array(SerializedTurn), Schema.Struct({ turns: Schema.Array(SerializedTurn) })])

const toTurn = (turn: SerializedTurn): ScriptedTurn => ({
  ...(turn.reasoning === undefined ? {} : { reasoning: turn.reasoning }),
  ...(turn.text === undefined ? {} : { text: turn.text }),
  ...(turn.toolCalls === undefined
    ? {}
    : { toolCalls: turn.toolCalls.map(call => ({ ...(call.id === undefined ? {} : { id: call.id }), name: call.name, params: call.params })) }),
  ...(turn.usage === undefined ? {} : { usage: turn.usage }),
  ...(turn.fail === undefined ? {} : { fail: turn.fail }),
  ...(turn.failAfterParts === undefined ? {} : { failAfterParts: turn.failAfterParts }),
})

const invalid = (file: string, message: string) =>
  cliErrors.failure(
    `${scriptedModelVariable} script ${file} is invalid: ${message}`,
    `Write a JSON array of turns (or {"turns": [...]}) with text/reasoning/toolCalls fields, or unset ${scriptedModelVariable}.`,
  )

/**
 * Loads the scripted model turns when `MAOCODE_SCRIPTED_MODEL` is set. The scripted provider is a real provider (same
 * decoding, usage, cost and spans), so demos and tests exercise the production model path without an API key.
 */
export const loadScriptedTurns: Effect.Effect<ReadonlyArray<ScriptedStep> | undefined, CliFailure, FileSystem.FileSystem> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const configured = yield* Config.option(Config.String(scriptedModelVariable)).pipe(
    Effect.mapError(error =>
      cliErrors.failure(`cannot read ${scriptedModelVariable}: ${error.message}`, `Check the environment, or unset ${scriptedModelVariable}.`),
    ),
  )
  const file = Option.getOrUndefined(configured)
  if (file === undefined || file.length === 0) return undefined
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError(() =>
        cliErrors.failure(`${scriptedModelVariable} points at ${file}, which cannot be read`, `Check the path, or unset ${scriptedModelVariable}.`),
      ),
    )
  const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ScriptFile))(text).pipe(Effect.mapError(error => invalid(file, error.message)))
  const turns = Schema.is(Schema.Array(SerializedTurn))(decoded) ? decoded : decoded.turns
  return turns.map(toTurn)
})
