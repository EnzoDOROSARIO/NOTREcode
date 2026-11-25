import { Schema } from 'effect'

/** The one ACP protocol version this agent speaks (schema v1). */
export const protocolVersion = 1

/**
 * The ACP method names this agent serves, plus the two client methods it calls. Handlers are keyed by these, so a typo
 * in a method string fails to compile instead of answering `-32601` at runtime.
 */
export const acpMethods = {
  initialize: 'initialize',
  newSession: 'session/new',
  loadSession: 'session/load',
  listSessions: 'session/list',
  prompt: 'session/prompt',
  cancel: 'session/cancel',
  requestPermission: 'session/request_permission',
  sessionUpdate: 'session/update',
} as const

/** A decoded JSON-RPC `params` value (absent when the request sent none); a handler decodes it with its request Schema. */
export type AcpParams = typeof Schema.Json.Type | undefined

export const ToolKind = Schema.Literals(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'])
export type ToolKind = typeof ToolKind.Type

export const ToolCallStatus = Schema.Literals(['pending', 'in_progress', 'completed', 'failed'])
export type ToolCallStatus = typeof ToolCallStatus.Type

export const StopReason = Schema.Literals(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'])
export type StopReason = typeof StopReason.Type

/** `session/prompt` content blocks. The optional fields ACP allows (`annotations`, `_meta`, `title`, `size`) are ignored. */
const TextBlock = Schema.Struct({ type: Schema.Literal('text'), text: Schema.String })
const ResourceLinkBlock = Schema.Struct({ type: Schema.Literal('resource_link'), uri: Schema.String, name: Schema.String })
const ResourceBlock = Schema.Struct({
  type: Schema.Literal('resource'),
  resource: Schema.Struct({ uri: Schema.String, text: Schema.optionalKey(Schema.String) }),
})
const ImageBlock = Schema.Struct({ type: Schema.Literal('image'), data: Schema.String, mimeType: Schema.String })
const AudioBlock = Schema.Struct({ type: Schema.Literal('audio'), data: Schema.String, mimeType: Schema.String })

export const ContentBlock = Schema.Union([TextBlock, ImageBlock, AudioBlock, ResourceLinkBlock, ResourceBlock])
export type ContentBlock = typeof ContentBlock.Type

export const InitializeRequest = Schema.Struct({
  protocolVersion: Schema.Int,
  clientCapabilities: Schema.optionalKey(Schema.Json),
  clientInfo: Schema.optionalKey(Schema.Json),
})

export const NewSessionRequest = Schema.Struct({
  cwd: Schema.String,
  mcpServers: Schema.Array(Schema.Json),
})

export const LoadSessionRequest = Schema.Struct({
  sessionId: Schema.String,
  cwd: Schema.String,
  mcpServers: Schema.Array(Schema.Json),
})

export const ListSessionsRequest = Schema.Struct({
  cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const PromptRequest = Schema.Struct({
  sessionId: Schema.String,
  prompt: Schema.Array(ContentBlock),
})

export const CancelNotification = Schema.Struct({ sessionId: Schema.String })

/** What the client answers to `session/request_permission`: one selected option, or `cancelled` for a cancelled turn. */
/** ACP v1 nests the outcome: `{ outcome: { outcome: 'selected', optionId } }`. */
export const RequestPermissionResponse = Schema.Struct({
  outcome: Schema.Union([
    Schema.Struct({ outcome: Schema.Literal('cancelled') }),
    Schema.Struct({ outcome: Schema.Literal('selected'), optionId: Schema.String }),
  ]),
})
export type RequestPermissionResponse = typeof RequestPermissionResponse.Type

const TextContent = Schema.Struct({ type: Schema.Literal('text'), text: Schema.String })

/** The `session/update` notifications this agent sends (`agent.ts` and `prompt-turn.ts` build them). */
export const SessionUpdate = Schema.Union([
  Schema.Struct({ sessionUpdate: Schema.Literal('agent_message_chunk'), content: TextContent }),
  Schema.Struct({ sessionUpdate: Schema.Literal('user_message_chunk'), content: TextContent }),
  Schema.Struct({ sessionUpdate: Schema.Literal('agent_thought_chunk'), content: TextContent }),
  Schema.Struct({
    sessionUpdate: Schema.Literal('tool_call'),
    toolCallId: Schema.String,
    title: Schema.String,
    kind: ToolKind,
    status: ToolCallStatus,
    rawInput: Schema.optionalKey(Schema.Json),
  }),
  Schema.Struct({ sessionUpdate: Schema.Literal('tool_call_update'), toolCallId: Schema.String, status: ToolCallStatus }),
])
export type SessionUpdate = typeof SessionUpdate.Type
