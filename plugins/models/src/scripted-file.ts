import { Config, Effect, FileSystem, Option, Schema } from 'effect'
import { ScriptedScript, ScriptFile, SerializedTurn } from './settings.ts'

/** `NOTRECODE_OFFLINE_MODEL=1`, the other test-only model switch a surface reads before it boots. */
export { offlineModelFlag } from './settings.ts'

/** The environment variable that points at a JSON script of model turns. */
const scriptedModelVariable = 'NOTRECODE_SCRIPTED_MODEL'

export class ScriptedModelInvalid extends Schema.TaggedError<ScriptedModelInvalid>()('ScriptedModelInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The script a boot replays, and the model a turn starts with when it names none (`scripted/default` unless the file says). */
export interface ScriptedModel {
  /** The file's turns as written: the `models` entry's `scripted.turns`, which it plays through `ScriptedScript.steps`. */
  readonly turns: ReadonlyArray<SerializedTurn>
  /** `scripted/<name>` when the file names one, else `undefined`: the turn keeps the agent's default. */
  readonly model: string | undefined
}

const invalid = (file: string, message: string, hint: string) =>
  new ScriptedModelInvalid({ message: `${scriptedModelVariable} script ${file} is invalid: ${message}`, hint })

const shapeHint = `Write a JSON array of turns (or {"turns": [...]}) with text/reasoning/toolCalls fields, or unset ${scriptedModelVariable}.`

const isTurnList = Schema.is(Schema.Array(SerializedTurn))

/**
 * The scripted model turns `NOTRECODE_SCRIPTED_MODEL` names, or `undefined` when it is unset. The scripted provider is a
 * real provider (same decoding, usage, cost and spans), so demos and tests exercise the production model path without an
 * API key. With a `match`, each conversation gets its own turns once the `models` entry plays them (`ScriptedScript.steps`).
 */
export const loadScriptedModel: Effect.Effect<ScriptedModel | undefined, ScriptedModelInvalid, FileSystem.FileSystem> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const configured = yield* Config.option(Config.String(scriptedModelVariable)).pipe(
    Effect.mapError(
      error =>
        new ScriptedModelInvalid({
          message: `cannot read ${scriptedModelVariable}: ${error.message}`,
          hint: `Check the environment, or unset ${scriptedModelVariable}.`,
        }),
    ),
  )
  const file = Option.getOrUndefined(configured)
  if (file === undefined || file.length === 0) return undefined
  const text = yield* fs.readFileString(file).pipe(
    Effect.mapError(
      () =>
        new ScriptedModelInvalid({
          message: `${scriptedModelVariable} points at ${file}, which cannot be read`,
          hint: `Check the path, or unset ${scriptedModelVariable}.`,
        }),
    ),
  )
  const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ScriptFile))(text).pipe(
    Effect.mapError(error => invalid(file, error.message, shapeHint)),
  )
  const bare = isTurnList(decoded)
  const turns = bare ? decoded : decoded.turns
  const bad = ScriptedScript.badMatch(turns)
  if (bad !== undefined)
    return yield* invalid(
      file,
      `match ${JSON.stringify(bad)} is not a regular expression`,
      `Fix the pattern (or drop \`match\` to play the turns in file order), or unset ${scriptedModelVariable}.`,
    )

  return { turns, model: bare || decoded.model === undefined ? undefined : `scripted/${decoded.model}` }
})
