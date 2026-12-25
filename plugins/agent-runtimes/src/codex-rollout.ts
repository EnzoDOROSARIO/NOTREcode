import type { ExternalEvent } from '@notrecode/agent-runtime-contracts/events'
import { codexProtocolId } from '@notrecode/agent-runtime-contracts/ids'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { Spend } from './spend.ts'

const TokenCount = Schema.Struct({
  type: Schema.Literal('event_msg'),
  payload: Schema.Struct({
    type: Schema.Literal('token_count'),
    info: Schema.Struct({
      total_token_usage: Schema.Struct({
        input_tokens: Schema.Number,
        cached_input_tokens: Schema.Number,
        /** Part of `input_tokens`, like the cached reads; older CLIs leave it out. */
        cache_write_input_tokens: Schema.optionalKey(Schema.Number),
        output_tokens: Schema.Number,
      }),
    }),
  }),
})
const decodeTokenCount = Schema.decodeUnknownOption(Schema.fromJsonString(TokenCount))

const TurnEdge = Schema.Struct({
  type: Schema.Literal('event_msg'),
  payload: Schema.Struct({
    type: Schema.Literals(['task_started', 'task_complete', 'turn_aborted']),
    turn_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
})
const decodeTurnEdge = Schema.decodeUnknownOption(Schema.fromJsonString(TurnEdge))

/** The end of a rollout read for its last turn: a long session's file has hundreds of megabytes. */
const tailBytes = 256 * 1024

const newestFirst = (names: ReadonlyArray<string>) => names.toSorted().toReversed()

/** `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<session>.jsonl`, searched from the newest day. */
const rolloutOf = Effect.fn('codex rollout file')(function* (input: { readonly codexHome: string; readonly sessionId: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const list = (directory: string) =>
    fs.readDirectory(directory).pipe(
      Effect.map(newestFirst),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )
  const suffix = `-${input.sessionId}.jsonl`
  const sessions = path.join(input.codexHome, 'sessions')
  for (const year of yield* list(sessions))
    for (const month of yield* list(path.join(sessions, year)))
      for (const day of yield* list(path.join(sessions, year, month))) {
        const directory = path.join(sessions, year, month, day)
        const found = (yield* list(directory)).find(name => name.startsWith('rollout-') && name.endsWith(suffix))
        if (found !== undefined) return Option.some(path.join(directory, found))
      }

  return Option.none<string>()
})

/**
 * The session's running total as its rollout last recorded it. `codex exec --json` reports usage only on
 * `turn.completed`: a turn that fails (a usage limit, a dropped stream) or is killed spent tokens its stream never names
 * (recorded, codex-cli 0.179: 23.8M input tokens of a failed turn, absent from usage). Same session ledger as
 * `turn.completed`, so only what grew since the last reading is new.
 */
const sessionSpent = Effect.fn('codex rollout spend')(function* (input: { readonly codexHome: string; readonly sessionId: string }) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* rolloutOf(input)
  if (Option.isNone(file)) return Option.none<ExternalEvent>()
  const text = yield* fs.readFileString(file.value).pipe(Effect.option)
  if (Option.isNone(text)) return Option.none<ExternalEvent>()
  const lines = text.value.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const decoded = decodeTokenCount(lines[index] ?? '')
    if (Option.isNone(decoded)) continue
    const total = decoded.value.payload.info.total_token_usage
    return Option.some<ExternalEvent>({
      _tag: 'Usage',
      provider: codexProtocolId,
      model: null,
      inputTokens: Math.trunc(total.input_tokens),
      outputTokens: Math.trunc(total.output_tokens),
      cachedTokens: Math.trunc(total.cached_input_tokens),
      ...Spend.cacheWrites(total.cache_write_input_tokens),
      costMicros: 0,
      ledger: 'session',
    })
  }

  return Option.none<ExternalEvent>()
})

/**
 * The turn the session ended on and its running total then, from the end of its rollout: where `thread/fork` can cut a
 * copy, and what that copy's own total starts at. None when the last turn did not complete, or when its end is longer
 * than what is read.
 */
const lastTurn = Effect.fn('codex rollout last turn')(function* (input: { readonly codexHome: string; readonly sessionId: string }) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* rolloutOf(input)
  if (Option.isNone(file)) return null
  const size = Number((yield* fs.stat(file.value)).size)
  const text = yield* fs.stream(file.value, { offset: Math.max(0, size - tailBytes) }).pipe(Stream.decodeText(), Stream.mkString)
  let turnId: string | null = null
  for (const line of text.split('\n').toReversed()) {
    if (turnId === null) {
      const edge = Option.getOrUndefined(decodeTurnEdge(line))?.payload
      if (edge === undefined) continue
      if (edge.type !== 'task_complete' || edge.turn_id == null) return null
      turnId = edge.turn_id
      continue
    }
    const total = Option.getOrUndefined(decodeTokenCount(line))?.payload.info.total_token_usage
    if (total === undefined) continue
    return {
      turnId,
      spent: {
        inputTokens: Math.trunc(total.input_tokens),
        outputTokens: Math.trunc(total.output_tokens),
        cachedTokens: Math.trunc(total.cached_input_tokens),
        ...Spend.cacheWrites(total.cache_write_input_tokens),
        costMicros: 0,
      },
    }
  }

  return null
})

export const CodexRollout = { sessionSpent, lastTurn }
