import { participantKinds } from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** The prefix of the run kinds external CLI turns run as. */
export const externalTurnKind = 'agent.external'

/**
 * The run kind of one agent's CLI turns (`agent.external.claude-code`). One kind per agent, so several external runtimes
 * load side by side (each registers its own `runs.body` impl) and each recognizes only the runs it can interrupt.
 */
export const externalTurnKindOf = (agentId: string) => `${externalTurnKind}.${agentId}`

/** The agent ids the built-in runtimes serve. `agent.run`'s match key is the agent id, so each one is its own impl. */
export const claudeCodeAgentId = 'claude-code'
export const codexAgentId = 'codex'

/** The `Extension` part kind that stores a CLI's own session id in the thread, so the next turn can `--resume` it. */
export const sessionMarkerKind = 'agent.external.session'

export const claudeCodeProtocolId = 'claude-code'
export const codexProtocolId = 'codex'
export const ExternalProtocolId = Schema.Literals([claudeCodeProtocolId, codexProtocolId])
export type ExternalProtocolId = typeof ExternalProtocolId.Type

/** Plugin options shared by both runtimes. `args` come before the protocol's own flags. */
export const ExternalRuntimeOptions = Schema.Struct({
  /** The CLI to run. Defaults to the protocol's name (`claude` or `codex`). */
  binary: Schema.optionalKey(Schema.String),
  /** Extra arguments, before the protocol flags. Do not add `--resume`, `--output-format` or `--input-format`. */
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Usage label for the model when the CLI does not report one; also what `agents.list` shows. */
  model: Schema.optionalKey(Schema.String),
  /** Resume the CLI session stored in the thread. Defaults to true; false always starts a fresh CLI session. */
  resume: Schema.optionalKey(Schema.Boolean),
})
export type ExternalRuntimeOptions = typeof ExternalRuntimeOptions.Type

/** The full definition the generic runtime takes; the two built-ins fill in the protocol-specific parts. */
export const ExternalAgentDefinition = Schema.Struct({
  ...ExternalRuntimeOptions.fields,
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/)),
  description: Schema.String,
  protocol: ExternalProtocolId,
})
export type ExternalAgentDefinition = typeof ExternalAgentDefinition.Type

const UsageFields = {
  provider: Schema.String,
  model: Schema.NullOr(Schema.String),
  inputTokens: Count,
  outputTokens: Count,
  cachedTokens: Count,
  costMicros: Count,
}

/**
 * One thing a CLI's JSON event stream said, normalized across CLIs. A line can carry several: an assistant line has
 * text and tool calls, a tool-result line has results, a result line has usage.
 */
export const ExternalEvent = Schema.Union([
  Schema.TaggedStruct('Session', { sessionId: Schema.String }),
  Schema.TaggedStruct('Model', { model: Schema.String }),
  Schema.TaggedStruct('Text', { text: Schema.String }),
  Schema.TaggedStruct('Reasoning', { text: Schema.String }),
  Schema.TaggedStruct('ToolCall', { callId: Schema.String, tool: Schema.String, input: Schema.Json }),
  Schema.TaggedStruct('ToolResult', { callId: Schema.String, output: Schema.Json, isError: Schema.Boolean }),
  Schema.TaggedStruct('Usage', UsageFields),
  Schema.TaggedStruct('Failure', { message: Schema.String }),
])
export type ExternalEvent = typeof ExternalEvent.Type

/** What one CLI process produced. Thread messages are the durable output; this is the process activity's journal entry. */
export const ExternalProcessResult = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Int),
  /** Set when the exit was a signal (an interrupt) instead of a code. */
  signal: Schema.NullOr(Schema.String),
  /** Lines that were not JSON in the protocol's shape; a diagnostic, never a failure by itself. */
  unhandledLines: Count,
  events: Count,
  /** Last lines of stderr, bounded: the recovery path names the CLI's own error. */
  stderr: Schema.String,
})
export type ExternalProcessResult = typeof ExternalProcessResult.Type

/** The turn run's input. The body re-reads the thread between `after` and `through`, so no prompt text is journaled. */
export const ExternalTurnInput = Schema.Struct({
  threadId: Schema.String,
  agent: Schema.String,
  /** The participant the CLI acts for. */
  user: Schema.Struct({ id: Schema.String, kind: Schema.Literals(participantKinds) }),
  /** Highest thread seq the previous turn answered; only messages after it are the new prompt. */
  after: Count,
  /** Highest thread seq this turn reads. Messages posted while it runs are the next turn's input. */
  through: Count,
  /** The CLI session to resume, or null for a fresh one. */
  sessionId: Schema.NullOr(Schema.String),
})
export type ExternalTurnInput = typeof ExternalTurnInput.Type

export const ExternalTurnOutput = Schema.Struct({
  sessionId: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Int),
  toolCalls: Count,
})
export type ExternalTurnOutput = typeof ExternalTurnOutput.Type

/** An external turn failed: the run carries this message, so `runs.get` shows the CLI's own error and the way out. */
export class ExternalAgentFailure extends Schema.TaggedError<ExternalAgentFailure>()('ExternalAgentFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** @internal One decoded JSON line, as the protocol parser returns it. */
export interface ExternalProtocol {
  readonly id: ExternalProtocolId
  /** The complete argument list for one turn, including the prompt when the CLI takes it as an argument. */
  readonly args: (input: { readonly prompt: string; readonly sessionId: string | null }) => ReadonlyArray<string>
  /** The line to write to stdin and then close, or null when the prompt goes in the arguments. */
  readonly stdin: (prompt: string) => string | null
  /** A model label for usage when the CLI reports none. */
  readonly defaultModel: string
  /** Decodes one stdout line. None for non-JSON and shapes this protocol does not know. */
  readonly parseLine: (line: string) => Option.Option<ReadonlyArray<ExternalEvent>>
}
