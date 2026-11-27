import type { ModelRequest, ScriptedStep, ScriptedTurn } from '@maocode/models'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'

/** The environment variable that points at a JSON script of model turns. */
const scriptedModelVariable = 'MAOCODE_SCRIPTED_MODEL'

const Failure = Schema.Literals(['rate-limited', 'overloaded', 'server', 'auth', 'invalid-request'])

/** The JSON form of `ScriptedTurn`: no functions, so a demo or a test can write the script as a file. */
const SerializedTurn = Schema.Struct({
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
  fail: Schema.optionalKey(Failure),
  failAfterParts: Schema.optionalKey(Failure),
})
type SerializedTurn = typeof SerializedTurn.Type

/**
 * Accepts a bare array of turns or `{ "turns": [...], "model": "scripted/alt" }`, so both shapes are natural to write by
 * hand. `model` is the id a turn starts with when it names none; omitted, the scripted provider's `scripted/default`.
 */
const ScriptFile = Schema.Union([
  Schema.Array(SerializedTurn),
  Schema.Struct({ turns: Schema.Array(SerializedTurn), model: Schema.optionalKey(Schema.String) }),
])

const isPattern = (source: string) => {
  try {
    new RegExp(source, 'u')
    return true
  } catch {
    return false
  }
}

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

/** The text a `match` is tested against: the first user message of the request, else every message. */
const conversationOf = (request: ModelRequest) => {
  const first = request.messages.find(message => message.role === 'user')
  return JSON.stringify(first === undefined ? request.messages : first.content)
}

/**
 * Routes each call to the first unplayed turn whose `match` fits its conversation. Every call still consumes one step,
 * so the script length bounds the calls as before; a call no turn fits gets a text saying so.
 *
 * Each `mao` process reads the script afresh, so a conversation first seen here may have been answered by another
 * process already (a run approved with `mao runs approve` resumes in a new one): its earlier assistant replies mark that
 * many of its turns as played.
 */
const routed = (turns: ReadonlyArray<SerializedTurn>): ReadonlyArray<ScriptedStep> => {
  const remaining = turns.map(turn => ({ turn, pattern: turn.match === undefined ? undefined : new RegExp(turn.match, 'u') }))
  const seen = new Set<string>()
  const pick = (request: ModelRequest): ScriptedTurn => {
    const conversation = conversationOf(request)
    if (!seen.has(conversation)) {
      seen.add(conversation)
      const answered = request.messages.filter(message => message.role === 'assistant').length
      for (let played = 0; played < answered; played++) {
        const earlier = remaining.findIndex(entry => entry.pattern !== undefined && entry.pattern.test(conversation))
        if (earlier < 0) break
        remaining.splice(earlier, 1)
      }
    }
    const at = remaining.findIndex(entry => entry.pattern === undefined || entry.pattern.test(conversation))
    const [found] = at < 0 ? [] : remaining.splice(at, 1)
    return found === undefined ? { text: [`(no scripted turn left for this conversation: ${conversation.slice(0, 80)})`] } : toTurn(found.turn)
  }
  return turns.map(() => pick)
}

const invalid = (file: string, message: string) =>
  cliErrors.failure(
    `${scriptedModelVariable} script ${file} is invalid: ${message}`,
    `Write a JSON array of turns (or {"turns": [...]}) with text/reasoning/toolCalls fields, or unset ${scriptedModelVariable}.`,
  )

/** The script a boot replays, and the model a turn starts with when it names none (`scripted/default` unless the file says). */
export interface ScriptedModel {
  readonly turns: ReadonlyArray<ScriptedStep>
  /** `scripted/<name>` when the file names one, else `undefined`: the turn keeps the agent's default, which the CLI then resolves. */
  readonly model: string | undefined
}

/**
 * Loads the scripted model turns when `MAOCODE_SCRIPTED_MODEL` is set. The scripted provider is a real provider (same
 * decoding, usage, cost and spans), so demos and tests exercise the production model path without an API key.
 */
export const loadScriptedTurns: Effect.Effect<ScriptedModel | undefined, CliFailure, FileSystem.FileSystem> = Effect.gen(function* () {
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
  const name = Schema.is(Schema.Array(SerializedTurn))(decoded) ? undefined : decoded.model
  for (const turn of turns)
    if (turn.match !== undefined && !isPattern(turn.match)) return yield* invalid(file, `match ${JSON.stringify(turn.match)} is not a regular expression`)
  const steps = turns.some(turn => turn.match !== undefined) ? routed(turns) : turns.map(toTurn)
  return { turns: steps, model: name === undefined ? undefined : `scripted/${name}` }
})
