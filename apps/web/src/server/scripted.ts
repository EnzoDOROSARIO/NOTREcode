import { type ScriptedStep, ScriptFile, SerializedTurn, toTurn } from '@maocode/models'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'

/** The environment variable that points at a JSON script of model turns, as `mao` uses it. */
export const scriptedModelVariable = 'MAOCODE_SCRIPTED_MODEL'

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
