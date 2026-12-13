import { agentsList } from '@notrecode/agent-loop/contracts'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { messagesList, threadsCreate, threadsGet, threadsList, ThreadTitles } from '@notrecode/threads/contracts'
import { approvalsSetMode } from '@notrecode/tools-core/contracts'
import { Clock, Effect, FileSystem, Option, Schema, SchemaRepresentation, Stdio, Stream } from 'effect'
import { cliErrors, type CliFailure } from '../errors.ts'
import { formats } from '../format.ts'
import { expandMentions } from '../mentions.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'
import { type Emitted, turns, type TurnOutcome } from '../turn.ts'
import { turnRender } from '../turn-render.ts'

const outputFormats = ['text', 'json', 'stream-json'] as const
type OutputFormat = (typeof outputFormats)[number]

const permissionModes = ['ask', 'auto-edit', 'full-access', 'full-auto'] as const
type PermissionMode = (typeof permissionModes)[number]

export interface HeadlessOptions {
  /** The positional prompt; `undefined` or `-` reads stdin. */
  readonly prompt: string | undefined
  readonly outputFormat: OutputFormat
  /** `-c`: the most recently updated thread of this project. */
  readonly continueLast: boolean
  /** `--resume <threadId>`. */
  readonly resume: string | undefined
  readonly agent: string | undefined
  readonly model: string | undefined
  readonly yes: boolean
  /** Hand the one turn to the running shared server and exit instead of running it in this process (`--detach`). */
  readonly detach: boolean
  /** Sets the thread's approval mode (`approvals.setMode`) before the turn. */
  readonly permissionMode: PermissionMode | undefined
  readonly workspace: boolean
  /** A JSON Schema the final answer must match; the decoded value is `structured_output`. */
  readonly jsonSchema: string | undefined
  /** stream-json: also emit reasoning deltas and the run journal's activity events. */
  readonly includePartialMessages: boolean
}

const readPrompt = (prompt: string | undefined) =>
  Effect.gen(function* () {
    if (prompt !== undefined && prompt !== '-') return prompt
    const stdio = yield* Stdio.Stdio
    if (prompt === undefined && (yield* stdio.stdinIsTerminal))
      return yield* cliErrors.failure(
        'no prompt: -p needs the prompt as an argument or on stdin',
        'Run `notre -p "<prompt>"`, or pipe it: `printf "<prompt>" | notre -p`.',
        'missing_required',
      )
    const text = yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
      Effect.mapError(error => cliErrors.failure(`stdin could not be read: ${error.message}`, 'Pass the prompt as an argument instead.')),
    )
    if (text.trim().length === 0)
      return yield* cliErrors.failure('the prompt on stdin is empty', 'Pipe a non-empty prompt, or pass it as an argument.', 'missing_required')

    return text
  })

/** `--json-schema` takes the schema inline; a value that is not JSON is read as a file path (`--json-schema schema.json`). */
const loadSchema = (value: string) =>
  Effect.gen(function* () {
    const text = value.trimStart().startsWith('{') ? value : yield* readFile(value)
    const parsed = yield* formats
      .parseJsonPayload(text)
      .pipe(
        Effect.mapError(error =>
          cliErrors.failure(`--json-schema is not JSON: ${error.message}`, 'Pass a JSON Schema object or a path to one.', 'invalid_value'),
        ),
      )
    const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
    const document = yield* Schema.decodeUnknownEffect(JsonObject)(parsed).pipe(
      Effect.mapError(() =>
        cliErrors.failure('--json-schema must be a JSON Schema object', 'Pass e.g. \'{"type":"object","properties":{…}}\'.', 'invalid_value'),
      ),
    )
    const definitions = yield* Schema.decodeUnknownEffect(Schema.UndefinedOr(Schema.Record(Schema.String, JsonObject)))(document['$defs']).pipe(
      Effect.orElseSucceed(() => undefined),
    )

    const schema = SchemaRepresentation.fromJsonSchemaDocument({ dialect: 'draft-2020-12', schema: document, definitions: definitions ?? {} })
    return { text: JSON.stringify(document), schema }
  })

const readFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(() => cliErrors.failure(`--json-schema file ${file} cannot be read`, 'Pass the schema inline or a readable path.', 'invalid_value')),
      )
  })

/** The final answer as JSON: the whole text, or the first fenced block when the model wrapped it. */
const extractJson = (text: string): string => {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/u.exec(text)
  return (fenced?.[1] ?? text).trim()
}

const structuredOutput = (schema: Schema.Top, answer: string) =>
  Effect.gen(function* () {
    const parsed = yield* formats
      .parseJsonPayload(extractJson(answer))
      .pipe(
        Effect.mapError(() =>
          cliErrors.failure(
            'the final answer is not JSON, so it cannot match --json-schema',
            'Retry, or make the prompt ask for JSON only; the text is in `result`.',
          ),
        ),
      )
    if (!Schema.is(schema)(parsed))
      return yield* cliErrors.failure(
        'the final answer does not match --json-schema',
        'Retry, or loosen the schema; the raw answer is in `result` (`--output-format json`).',
      )

    return parsed
  })

/** Tokens and cost of this turn, from the usage ledger (every model call records one entry). */
const usageOf = (kernel: KernelShape, threadId: string, since: number) =>
  kernel.invoke(usageReport, { groupBy: 'thread', thread: threadId, from: since }).pipe(
    Effect.map(report =>
      report.groups.reduce(
        (total, group) => ({
          input_tokens: total.input_tokens + group.inputTokens,
          output_tokens: total.output_tokens + group.outputTokens,
          cached_tokens: total.cached_tokens + group.cachedTokens,
          cost_micros: total.cost_micros + group.costMicros,
        }),
        { input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_micros: 0 },
      ),
    ),
    Effect.orElseSucceed(() => ({ input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_micros: 0 })),
  )

const subtypeOf = (state: string) => {
  switch (state) {
    case 'completed':
      return 'success'
    case 'cancelled':
      return 'error_cancelled'
    case 'waitingApproval':
      return 'error_waiting_approval'
    // An agent turn parks in `waiting` only when a review gate holds it: `notre review list` shows the decision to make.
    case 'waiting':
      return 'error_waiting_review'
    default:
      return 'error_during_execution'
  }
}

/** Runs whose kind says an external CLI agent: their answer lands in the thread, never in the agent event stream. */
const externalRunPrefix = 'agent.external.'

/**
 * What an external agent answered in this turn: the text parts of the messages it posted to the thread since the turn
 * started (`author.kind` agent, so the prompt and the run's journal stay out). `runs.watch` carries its lifecycle, and
 * agent-runtimes posts each CLI answer as a message, so the stream alone is empty for these runs.
 */
const answerFromThread = (kernel: KernelShape, threadId: string, since: number) =>
  kernel.invoke(messagesList, { thread: threadId, limit: 500 }).pipe(
    Effect.map(page =>
      page.messages
        .filter(message => message.author.kind === 'agent' && message.at >= since)
        .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
        .join('\n')
        .trim(),
    ),
    Effect.orElseSucceed(() => ''),
  )

/** The thread this turn posts to: `--resume`, `-c` (latest in the project), or a new one titled from the prompt. */
const threadFor = (kernel: KernelShape, options: HeadlessOptions, project: string, prompt: string) =>
  Effect.gen(function* () {
    if (options.resume !== undefined && options.resume.length > 0)
      return yield* kernel.invoke(threadsGet, { thread: options.resume }).pipe(Effect.mapError(cliErrors.renderError))
    if (options.continueLast || options.resume === '') {
      const page = yield* kernel.invoke(threadsList, { project, limit: 1 }).pipe(Effect.mapError(cliErrors.renderError))
      const [latest] = page.threads
      if (latest === undefined)
        return yield* cliErrors.failure(
          `no thread in ${project} to continue`,
          'Drop -c to start a new thread, or pass --resume <threadId> (`notre threads list`).',
          'not_found',
        )
      return latest
    }
    return yield* kernel.invoke(threadsCreate, { title: ThreadTitles.fromMessage(prompt), project }).pipe(Effect.mapError(cliErrors.renderError))
  })

/**
 * `notre -p`: one headless turn (Claude Code's `-p` contract). `text` streams the answer to stdout; `json` prints one
 * result object; `stream-json` prints one JSON line per event, then the result. The thread and run are durable:
 * `notre -c -p …` continues the same thread, `notre runs show <runId>` inspects the run.
 */
export const runHeadless = (options: HeadlessOptions) => {
  if (options.continueLast && options.resume !== undefined)
    return Effect.fail(
      cliErrors.failure('-c and --resume both pick a thread', 'Use one: -c for the latest thread here, --resume [<id>] for a given thread.', 'invalid_value'),
    )
  if (options.workspace && (options.continueLast || options.resume !== undefined))
    return Effect.fail(cliErrors.failure('--workspace creates a workspace with a new thread', 'Drop -c/--resume, or drop --workspace.', 'invalid_value'))
  return Effect.gen(function* () {
    const prompt = yield* readPrompt(options.prompt)
    // `--detach`: the turn outlives this command, so it needs no runtime here, only the server's door (`shared-server/detach.ts`).
    if (options.detach) {
      const detached = yield* Effect.promise(() => import('../shared-server/detach.ts'))
      return yield* detached.detachTurn({
        prompt,
        title: ThreadTitles.fromMessage(prompt),
        thread: options.resume,
        continueLast: options.continueLast,
        agent: options.agent,
        model: options.model,
      })
    }
    const schema = options.jsonSchema === undefined ? undefined : yield* loadSchema(options.jsonSchema)
    return yield* withCliRuntime(
      ({ kernel, project, runtime }) =>
        Effect.gen(function* () {
          const out = yield* Output
          const settings = yield* CliSettings
          const startedAt = yield* Clock.currentTimeMillis
          const thread = yield* threadFor(kernel, options, project, prompt)
          // `--json` is the global "print the document" flag; a `-p` run honors it by answering with the result object,
          // instead of a mode that suppresses the transcript with no document to replace it and printed nothing at all.
          const format = options.outputFormat === 'text' && settings.json ? 'json' : options.outputFormat
          if (format !== options.outputFormat)
            yield* out.status('[--json: printing the result document · `--output-format json|stream-json` picks the mode explicitly]')
          if (options.resume === '') yield* out.status(`[--resume with no thread: continuing the most recent thread ${thread.id}]`)
          if (options.permissionMode !== undefined)
            yield* kernel
              .invoke(approvalsSetMode, { level: 'thread', id: thread.id, mode: options.permissionMode })
              .pipe(Effect.mapError(cliErrors.renderError))
          const expanded = yield* expandMentions({ text: prompt, project })
          const parts =
            schema === undefined
              ? expanded.parts
              : [
                  ...expanded.parts,
                  {
                    _tag: 'Text' as const,
                    text: `Answer with only one JSON value, no prose, matching this JSON Schema:\n${schema.text}`,
                  },
                ]
          const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.mapError(cliErrors.renderError))
          const agent = agents.find(candidate => (options.agent === undefined ? candidate.isDefault : candidate.id === options.agent))
          const model = options.model ?? agent?.model ?? null

          const transcript = turns.transcript()
          const phase = yield* turnRender.progress
          const streamLine = (emitted: Emitted, seq: number, at: number) =>
            out.line(
              JSON.stringify({ type: emitted.event.type, seq, at, session_id: thread.id, threadId: thread.id, runId: emitted.runId, ...payloadOf(emitted) }),
            )
          const emitter = yield* turns.sequencedEmitter((emitted: Emitted, seq: number) =>
            Effect.gen(function* () {
              if (format === 'text') return yield* turnRender.textRenderer(transcript.push, phase)(emitted)
              transcript.push(emitted.event)
              if (format !== 'stream-json') return
              const partial = emitted.event.type === 'reasoning_delta' || emitted.event.type === 'run_activity'
              if (partial && !options.includePartialMessages) return
              yield* streamLine(emitted, seq, yield* Clock.currentTimeMillis)
            }),
          )
          if (format === 'stream-json')
            yield* out.line(
              JSON.stringify({
                type: 'system',
                subtype: 'init',
                seq: 0,
                at: startedAt,
                session_id: thread.id,
                threadId: thread.id,
                runId: null,
                agent: agent?.id ?? options.agent ?? null,
                model,
                cwd: project,
                attached: expanded.attached,
              }),
            )
          if (expanded.attached.length > 0 && format === 'text') yield* out.status(`[attached ${expanded.attached.join(', ')}]`)

          const result = <S>(outcome: TurnOutcome | undefined, failure: CliFailure | undefined, structured: S, answer: string) =>
            Effect.gen(function* () {
              const usage = yield* usageOf(kernel, thread.id, startedAt)
              const state = outcome?.run.state ?? 'failed'
              const finishedAt = yield* Clock.currentTimeMillis

              // An external agent's one CLI turn is one turn, even though no step event announced it.
              const counted = outcome?.steps ?? 0
              const external = outcome !== undefined && outcome.run.kind.startsWith(externalRunPrefix)
              return {
                type: 'result',
                subtype: failure === undefined ? subtypeOf(state) : 'error',
                is_error: failure !== undefined || state !== 'completed',
                result: answer,
                ...(structured === undefined ? {} : { structured_output: structured }),
                session_id: thread.id,
                threadId: thread.id,
                runId: outcome?.run.runId ?? null,
                state,
                reason: outcome?.run.reason ?? null,
                num_turns: external && state === 'completed' ? Math.max(1, counted) : counted,
                duration_ms: finishedAt - startedAt,
                usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, cached_tokens: usage.cached_tokens },
                total_cost_usd: usage.cost_micros / 1_000_000,
                ...(failure === undefined ? {} : { error: { code: failure.code, message: failure.message, hint: failure.hint } }),
              }
            })

          const turn = yield* turnRender
            .withProgress(
              phase,
              turns.run({
                kernel,
                threadId: thread.id,
                start: { _tag: 'message', parts, attachments: expanded.attachments },
                agent: options.agent,
                model: options.model,
                decide: turnRender.oneShotDecide({ yes: options.yes, interactive: format === 'text' }),
                emit: emitter.emit,
              }),
            )
            .pipe(Effect.result)

          if (turn._tag === 'Failure') {
            // A failed turn can still have answered before it failed: the thread holds it.
            const partial = yield* answerFromThread(kernel, thread.id, startedAt)
            if (format === 'json') yield* out.line(JSON.stringify(yield* result(undefined, turn.failure, undefined, partial)))
            if (format === 'stream-json')
              yield* out.line(
                JSON.stringify({
                  ...(yield* result(undefined, turn.failure, undefined, partial)),
                  seq: yield* emitter.next,
                  at: yield* Clock.currentTimeMillis,
                }),
              )
            return yield* turn.failure
          }
          // A turn that delegated rests before its subagents finish: wait for them and for the turns their reports wake.
          const woken =
            turn.success.run.state === 'completed'
              ? yield* turns.awaitDelegated({
                  kernel,
                  threadId: thread.id,
                  firstRunId: turn.success.run.runId,
                  follow: runId => Effect.ignore(turns.attach({ kernel, threadId: thread.id, runId, after: undefined, emit: emitter.emit })),
                  supervise: Effect.gen(function* () {
                    const { TriggersRuntime } = yield* Effect.promise(() => import('@notrecode/runtime'))
                    if (!TriggersRuntime.supervise(runtime.config)) return
                    const { superviseTriggers } = yield* Effect.promise(() => import('../repl-loop.ts'))
                    yield* superviseTriggers(kernel)
                  }),
                })
              : Option.none()
          const outcome = Option.match(woken, { onNone: () => turn.success, onSome: run => ({ ...turn.success, run }) })
          // The event transcript holds the streamed answer. A turn whose deltas never reached this process (an event fiber
          // cut before delivery) still posted its answer as thread messages, so the printer reads it back there; a woken
          // coordinator's answer is the thread's last word, whatever part of its stream the follow caught.
          const answer = Option.isSome(woken)
            ? yield* answerFromThread(kernel, thread.id, woken.value.createdAt)
            : transcript.text() === '' && outcome.run.kind.startsWith(externalRunPrefix)
              ? yield* answerFromThread(kernel, thread.id, startedAt)
              : transcript.text()
          const structured =
            schema !== undefined && outcome.run.state === 'completed'
              ? yield* structuredOutput(schema.schema, transcript.finalAnswer() === '' ? answer : transcript.finalAnswer()).pipe(Effect.result)
              : undefined
          const failure = structured?._tag === 'Failure' ? structured.failure : undefined
          const summary = yield* result(outcome, failure, structured?._tag === 'Success' ? structured.success : undefined, answer)
          if (format === 'json') yield* out.line(JSON.stringify(summary))
          if (format === 'stream-json') yield* out.line(JSON.stringify({ ...summary, seq: yield* emitter.next, at: yield* Clock.currentTimeMillis }))
          if (format === 'text') {
            // Nothing streamed the answer, so print the one read back from the thread before the run line.
            if (transcript.text() === '' && answer !== '') yield* out.line(answer)
            yield* out.status(`run ${outcome.run.runId}: ${outcome.run.state}`)
          }
          if (failure !== undefined) return yield* failure
          return yield* stateFailure(outcome)
        }),
      // Every capability (the full profile), like `chat`: a parked turn resumes on the same plugin set it pinned.
      { autoWorkspace: options.workspace },
    )
  })
}

/** A run that did not complete is a failed command: `failed` exits 1, `cancelled` 130, each with how to look or retry. */
const stateFailure = (outcome: TurnOutcome) => {
  const run = outcome.run
  if (run.state === 'completed') return Effect.void
  if (run.state === 'cancelled')
    return Effect.fail(
      cliErrors.failure(
        `the turn was cancelled${run.reason === null ? '' : `: ${run.reason}`}`,
        `Continue the thread with \`notre -c -p "<prompt>"\`.`,
        'cancelled',
      ),
    )
  if (run.state === 'waiting')
    return Effect.fail(
      cliErrors.failure(
        'the turn is held for review',
        `Decide it with \`notre review list\`, then \`notre review accept|changes|reject <review>\`; the run continues or ends from there.`,
        'not_applied',
      ),
    )
  // One sentence, one next step: the run line above names the run. A reason can carry the recovery its provider
  // classified (`ModelError: sentence — hint`); the tag stays out of the sentence and that hint wins over the generic retry.
  const parts = (run.reason ?? '').split(' — ')
  const said = (parts[0] ?? '').replace(/^(?:[A-Z][a-z0-9]+){2,}:\s*/u, '').trim()
  const classified = parts.slice(1).join(' — ').trim()
  return Effect.fail(
    cliErrors.failure(
      said.length > 0 ? said : `the turn ended ${run.state}`,
      classified.length > 0 ? classified : `Run \`notre runs show ${run.runId}\` to see why, or \`notre runs retry ${run.runId}\` to try it again.`,
    ),
  )
}

/** The event's own fields for a stream-json line (its `type` is already on the line); every event names its own. */
const payloadOf = (emitted: Emitted) => {
  const event = emitted.event
  switch (event.type) {
    case 'step_start':
      return { step: event.step }
    case 'delta':
    case 'reasoning_delta':
      return { text: event.text }
    case 'tool_call':
      return { callId: event.callId, operationId: event.operationId, input: event.input }
    case 'tool_result':
      return { callId: event.callId, is_error: event.isError }
    case 'approval':
      return { callId: event.callId, reason: event.reason }
    case 'compacted':
      return { pruned: event.pruned, summarizedThrough: event.summarizedThrough }
    case 'step_finish':
      return { step: event.step, finishReason: event.finishReason }
    case 'turn_finish':
      return { stopReason: event.stopReason }
    case 'run':
      return { state: event.state, reason: event.reason }
    case 'run_activity':
      return { name: event.name, status: event.status, error: event.error }
    case 'run_compensation':
      return { state: event.state, steps: event.steps, error: event.error }
    case 'steer':
      return { messageId: event.messageId, mode: event.mode, state: event.state }
  }
}
