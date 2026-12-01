import { Option, Schema } from 'effect'
import {
  type ExternalEvent,
  type ExternalProtocol,
  type ExternalProtocolArgs,
  type ExternalProtocolReport,
  vibeProtocolId,
} from '@maocode/agent-runtime-contracts'
import { jsonOf, short } from './protocol-lines.ts'

/**
 * The model a Vibe turn asks for unless the runtime sets one: DeepSeek V4.1 Flash, Mistral's own API name for it
 * (`deepseek-v4-1-flash-1017`, its model id and its alias in https://docs.mistral.ai/models/deepseek-v4-flash-1017).
 * Vibe 3.x takes it per turn with `--model <alias>`, which only a new session accepts, and never writes it to the
 * user's config.
 */
export const vibeDefaultModel = 'deepseek-v4-1-flash-1017'

/**
 * Vibe 3.x `--output streaming` writes one JSON line per *completed history entry* (app-server `PublicHistoryEntry`),
 * not per model message: `{ type: 'message' | 'reasoning' | 'effect' | 'callback' | 'checkpoint' | 'notice', id, … }`.
 * The stream names neither the session nor the tokens, so `report` reads them from `--output-dir`'s `export.json`.
 *
 * Vibe 1.0.4 (the C0 recording) streams dumps of its own message class instead (`{ role, content, tool_calls, name,
 * tool_call_id }`) and has neither these entries nor `--output-dir` or `--model`; this protocol serves 3.x only, and a
 * 1.0.4 line decodes as unhandled output.
 */
const VibeContentBlock = Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })

const VibeMessage = Schema.Struct({
  type: Schema.Literal('message'),
  id: Schema.String,
  role: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(Schema.Array(VibeContentBlock)),
})

const VibeReasoning = Schema.Struct({
  type: Schema.Literal('reasoning'),
  id: Schema.String,
  text: Schema.String,
})

const VibeEffect = Schema.Struct({
  type: Schema.Literal('effect'),
  id: Schema.String,
  // The model's call id; the entry id is the fallback when a server omits it.
  toolCallId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  detail: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.optionalKey(Schema.String),
      toolName: Schema.optionalKey(Schema.String),
      input: Schema.optionalKey(Schema.Json),
    }),
  ),
  state: Schema.optionalKey(
    Schema.Struct({
      status: Schema.optionalKey(Schema.String),
      output: Schema.optionalKey(Schema.Json),
      outputText: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.NullOr(Schema.Struct({ message: Schema.String }))),
      display: Schema.optionalKey(Schema.Struct({ success: Schema.optionalKey(Schema.Boolean) })),
    }),
  ),
})

/** The entries this runtime maps; a callback, a checkpoint or a notice line is recognized and dropped. */
const VibeLine = Schema.Union([
  VibeMessage,
  VibeReasoning,
  VibeEffect,
  Schema.Struct({ type: Schema.Literal('callback'), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal('checkpoint'), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal('notice'), id: Schema.String }),
])
const decodeLine = Schema.decodeUnknownOption(VibeLine)

const effectEvents = (effect: typeof VibeEffect.Type): ReadonlyArray<ExternalEvent> => {
  const detail = effect.detail
  const state = effect.state
  const callId = effect.toolCallId ?? effect.id
  const tool = detail?.toolName ?? detail?.kind ?? 'tool'
  const display = state?.display
  const isError = state?.status === 'failed' || state?.error != null || display?.success === false
  return [
    { _tag: 'ToolCall', callId, tool, input: detail?.input ?? null },
    {
      _tag: 'ToolResult',
      callId,
      output: { output: state?.output ?? state?.outputText ?? null, error: state?.error?.message ?? null },
      isError,
    },
  ]
}

/** One completed entry: the answer's text, its reasoning, or a finished tool call. A user entry echoes the prompt. */
const vibeEvents = (line: string): Option.Option<ReadonlyArray<ExternalEvent>> => {
  const parsed = jsonOf(line)
  if (Option.isNone(parsed)) return Option.none()
  const decoded = decodeLine(parsed.value)
  if (Option.isNone(decoded)) return Option.none()
  const value = decoded.value
  if (value.type === 'message') {
    if (value.role !== undefined && value.role !== 'assistant') return Option.some([])
    const events: Array<ExternalEvent> = []
    for (const block of value.content ?? []) if (block.type === 'text' && block.text !== undefined) events.push({ _tag: 'Text', text: block.text })
    return Option.some(events)
  }
  if (value.type === 'reasoning') return Option.some([{ _tag: 'Reasoning', text: value.text }])
  if (value.type === 'effect') return Option.some(effectEvents(value))
  return Option.some([])
}

const VibeUsage = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.Number),
  output_tokens: Schema.optionalKey(Schema.Number),
  cached_input_tokens: Schema.optionalKey(Schema.Number),
})

const VibeExport = Schema.Struct({
  session_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usage: Schema.optionalKey(Schema.NullOr(VibeUsage)),
  cost_usd: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  error: Schema.optionalKey(Schema.NullOr(Schema.Struct({ message: Schema.String }))),
})
const decodeExport = Schema.decodeUnknownOption(VibeExport)

const whole = (value: number | undefined) => (value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.trunc(value)))

/**
 * `export.json` carries what the stream cannot: the session to resume, the tokens and cost this run spent, and the
 * failure text of a run that ended before answering. A silent outcome (`terminated`, `aborted`) has no error to add.
 */
const vibeReport = (json: Schema.Json): ReadonlyArray<ExternalEvent> => {
  const decoded = decodeExport(json)
  if (Option.isNone(decoded)) return []
  const exported = decoded.value
  const events: Array<ExternalEvent> = []
  if (exported.session_id !== undefined && exported.session_id !== null) events.push({ _tag: 'Session', sessionId: exported.session_id })
  const usage = exported.usage ?? null
  if (usage !== null && whole(usage.input_tokens) + whole(usage.output_tokens) > 0) {
    const cost = exported.cost_usd ?? 0
    events.push({
      _tag: 'Usage',
      provider: vibeProtocolId,
      model: null,
      inputTokens: whole(usage.input_tokens),
      outputTokens: whole(usage.output_tokens),
      cachedTokens: whole(usage.cached_input_tokens),
      costMicros: Number.isFinite(cost) ? Math.max(0, Math.round(cost * 1_000_000)) : 0,
    })
  }
  const failure = exported.error ?? null
  if (failure !== null && failure.message !== '') events.push({ _tag: 'Failure', message: short(failure.message, 2_000) })
  return events
}

const vibeReportFile: ExternalProtocolReport = { flag: '--output-dir', file: 'export.json', read: vibeReport }

const vibeArgs = (input: ExternalProtocolArgs) => [
  '-p',
  input.prompt,
  '--output',
  'streaming',
  ...(input.exportDir == null ? [] : [vibeReportFile.flag, input.exportDir]),
  // A remote turn runs in a worker run directory no trust list on that machine names: without `--trust` Vibe ignores
  // the project's AGENTS.md and .agents there. A local turn keeps the user's own trust decision, so this is opt-in.
  ...(input.trustWorkspace === true ? ['--trust'] : []),
  // A headless turn has no user to ask, so an unapproved tool is denied. Only a full-access thread approves every call.
  ...(input.fullAccess ? ['--auto-approve'] : []),
  // `--model` is a new session's only: Vibe refuses it on a resumed one, which keeps the model it already ran.
  ...(input.sessionId === null ? ['--model', input.model ?? vibeDefaultModel] : ['--resume', input.sessionId]),
]

/**
 * `--model` names a model alias the CLI's catalog must know: an unknown one is a usage error (exit 1), so the hint names
 * the way back when the default is not served to this account.
 */
const vibeFailureHint =
  'For sign-in, use Vibe 3.1.5 or newer and run `mao accounts login <account>`. `agent-runtimes.auth` oidc is the built-in default (subscription browser login); an API-key login needs `mao config set agent-runtimes.auth cli`. If Vibe rejected the model, pick another alias with `vibe` /model and set the runtime option { model: "<alias>" }.'

// Vibe's OIDC mode resolves the browser session instead of looking in dotenv or the OS keyring for an API key.
export const vibeSubscriptionEnvironment = { VIBE_CLI_OIDC_ENABLED: '1', MISTRAL_API_KEY: null } as const

/** `vibe -p <prompt> --output streaming --output-dir <dir> [--auto-approve] [--model <alias> | --resume <session>]`. */
export const vibeProtocol: ExternalProtocol = {
  id: vibeProtocolId,
  binary: 'vibe',
  defaultModel: vibeDefaultModel,
  args: vibeArgs,
  stdin: () => null,
  parseLine: vibeEvents,
  report: vibeReportFile,
  failureHint: vibeFailureHint,
}
