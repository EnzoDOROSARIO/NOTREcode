import { Option, Schema } from 'effect'

/** Who reads the hint: a person at `notre`, a model over MCP, or a program on the SDK. */
export type HintChannel = 'cli' | 'mcp' | 'sdk'

/** The fields a kernel or transport error carries; decoded once, so a class instance and a wire payload read alike. */
const ErrorFields = Schema.Struct({
  _tag: Schema.optional(Schema.String),
  operationId: Schema.optional(Schema.String),
  by: Schema.optional(Schema.String),
  removed: Schema.optional(Schema.Array(Schema.String)),
  hint: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Unknown),
})
type ErrorFields = typeof ErrorFields.Type

const fieldsOf = Schema.decodeUnknownOption(ErrorFields)

const unexpected = 'Unexpected failure: report it with its stack.'

/** The same step in each channel's words: a `notre` command at a terminal, the operation id for a model or a program. */
const step = (channel: HintChannel, command: string, operation: string): string => (channel === 'cli' ? `\`notre ${command}\`` : operation)

/**
 * The recovery path per kernel tag, for a wire error that arrived without one (an older peer). The transport's errors
 * need no entry: their `hint` is a required field with a default, so it is always there.
 */
const fallbacks = {
  OperationDenied: ({ operationId = 'it', by = 'a guard' }, channel) =>
    by === 'transport'
      ? `The server does not expose ${operationId} to this token: add it to server.expose, or call it in-process with connectLocal.`
      : `${by} refused it: ${step(channel, `ops explain ${operationId}`, 'operations.explain')} shows the guard; ask a person, or set ${step(channel, 'config set approvals.mode <mode> --thread <thread-id>', 'approvals.mode')}.`,
  ApprovalRequired: (_, channel) =>
    `A person must approve this call (${step(channel, 'runs approve <run-id>', 'runs.approve')}), or widen ${step(channel, 'config set approvals.mode auto-edit --thread <thread-id>', 'approvals.mode')}.`,
  ResolutionError: ({ operationId = 'it' }, channel) =>
    `Enable the plugin that defines ${operationId} (${step(channel, 'plugins enable <plugin>', 'plugins.enable')}); ${step(channel, `ops explain ${operationId}`, 'operations.explain')} shows how it resolves.`,
  InvalidInput: ({ operationId = 'it' }, channel) => `${step(channel, `ops describe ${operationId}`, 'tools.list')} shows the input it takes.`,
  PlanDrift: ({ removed = [] }, channel) =>
    `Reinstall ${removed.join(', ') || 'the removed plugins'} (${step(channel, 'plugins revert <plugin>', 'plugins.revert')}), or re-pin the run.`,
  OperationFailed: ({ operationId = 'it' }, channel) =>
    `${step(channel, `ops describe ${operationId}`, 'tools.list')} lists its errors; fix the input or environment, then retry.`,
} satisfies Record<string, (fields: ErrorFields, channel: HintChannel) => string>

const isTableTag = (tag: string | undefined): tag is keyof typeof fallbacks => tag !== undefined && Object.hasOwn(fallbacks, tag)

/**
 * The one recovery path for a failed call, in the channel's words: the operation's own `hint` wins (an
 * `OperationFailed` carries the typed error's hint inside it), then the wire error's, then this table. Never empty.
 */
export const errorHint = (input: { readonly error: unknown; readonly channel: HintChannel }): string => {
  const decoded = fieldsOf(input.error)
  if (Option.isNone(decoded)) return unexpected
  const fields = decoded.value
  const inner = fields._tag === 'OperationFailed' ? Option.getOrUndefined(fieldsOf(fields.error))?.hint : undefined
  const own = inner ?? fields.hint
  if (own !== undefined && own.trim() !== '') return own
  return isTableTag(fields._tag) ? fallbacks[fields._tag](fields, input.channel) : unexpected
}
