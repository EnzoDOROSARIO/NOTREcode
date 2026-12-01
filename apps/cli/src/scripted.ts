import type { ModelRequest } from '@maocode/models/contracts'
import { type ScriptedStep, type ScriptedTurn, ScriptFile, SerializedTurn, toTurn } from '@maocode/models/settings'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'

/** The environment variable that points at a JSON script of model turns. */
const scriptedModelVariable = 'MAOCODE_SCRIPTED_MODEL'

const isPattern = (source: string) => {
  try {
    new RegExp(source, 'u')
    return true
  } catch {
    return false
  }
}

/**
 * The `<thread-lineage>` turn the agent loop inserts before a child's own message. It names the parent's
 * title, so it would route every subagent to its coordinator's turns; the child's conversation starts at its task.
 */
const isLineageTurn = (message: ModelRequest['messages'][number]) =>
  message.role === 'user' && typeof message.content === 'string' && message.content.startsWith('<thread-lineage>')

/** The text a `match` is tested against: the first user message of the request, else every message. */
const conversationOf = (request: ModelRequest) => {
  const first = request.messages.find(message => message.role === 'user' && !isLineageTurn(message))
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
