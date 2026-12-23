import { Option, Schema } from 'effect'

/**
 * What may be sent to `notre serve` again after a connection failed, shared by the two pipes an agent CLI reaches it
 * through (`forward.ts` on stdio, `forward-http.ts` over HTTP). A request that never reached a server is always sent again. One
 * that did, and lost its answer, is sent again only when running it twice changes nothing.
 */

/** How a dial fails before one byte of the request left: nothing on the other side can have run it. */
const unreachable = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'])

const decodeFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.optional(Schema.String),
    errors: Schema.optional(Schema.Array(Schema.Unknown)),
    reason: Schema.optional(Schema.Unknown),
    cause: Schema.optional(Schema.Unknown),
  }),
)

const RpcId = Schema.Union([Schema.String, Schema.Number, Schema.Null])
export type RpcId = typeof RpcId.Type

const RpcMessage = Schema.Struct({
  id: Schema.optionalKey(RpcId),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  result: Schema.optionalKey(Schema.Json),
})
export type RpcMessage = typeof RpcMessage.Type

/** One JSON-RPC message; `None` for a batch or for anything else. */
export const decodeRpc = Schema.decodeUnknownOption(Schema.fromJsonString(RpcMessage))

/** The requests that only read or only open a session. Anything not named here counts as one that changes something. */
const repeatable = new Set([
  'initialize',
  'server/discover',
  'ping',
  'tools/list',
  'prompts/list',
  'prompts/get',
  'resources/list',
  'resources/templates/list',
  'resources/read',
  'completion/complete',
  'logging/setLevel',
  'notifications/initialized',
  'notifications/cancelled',
  'notifications/roots/list_changed',
])

const decodeListed = Schema.decodeUnknownOption(
  Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({ name: Schema.String, annotations: Schema.optionalKey(Schema.Struct({ readOnlyHint: Schema.optionalKey(Schema.Boolean) })) }),
    ),
  }),
)

/** Which tools only read, as the `tools/list` answers that passed by named them (`readOnlyHint`). */
export class ReadOnlyTools {
  readonly #names = new Set<string>()

  /** Reads one answer; one that lists no tools changes nothing. */
  learn(message: RpcMessage): void {
    const listed = decodeListed(message.result)
    if (Option.isNone(listed)) return
    for (const tool of listed.value.tools)
      if (tool.annotations?.readOnlyHint === true) this.#names.add(tool.name)
      else this.#names.delete(tool.name)
  }

  /** Whether a request whose answer was lost may be sent once more. */
  mayResend(message: RpcMessage): boolean {
    if (message.method === undefined) return false
    if (message.method !== 'tools/call') return repeatable.has(message.method)
    const name = message.params?.name
    return typeof name === 'string' && this.#names.has(name)
  }
}

/** A tool result only the pipe can give, in the protocol's own shape so the model reads it instead of a transport error. */
const toolNotice = (id: RpcId, text: string) =>
  JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true, resultType: 'complete' } })

/** What became of a request that got no answer, and what its caller is told. */
export class Unanswered {
  /** Whether this failure, or what caused it, says that no server took the connection. */
  static neverArrived(error: unknown): boolean {
    return Option.exists(decodeFailure(error), ({ code, errors = [], reason, cause }) => {
      if (code !== undefined) return unreachable.has(code)
      if (errors.length > 0) return errors.every(Unanswered.neverArrived)
      return Unanswered.neverArrived(reason) || Unanswered.neverArrived(cause)
    })
  }

  /** The call was delivered and its answer was lost: only the caller can find out whether it ran. */
  static lost(id: RpcId): string {
    return toolNotice(
      id,
      'notre serve stopped while this call was running, so its answer is lost. It may or may not have taken effect. It was not sent again: check whether it did, then call it again only if it did not.',
    )
  }

  /** The call reached no server in the time it could wait. */
  static neverSent(id: RpcId, waited: string): string {
    return toolNotice(
      id,
      `notre serve did not answer for ${waited}, so this call was never sent and changed nothing. It is probably restarting: call it again in a minute. If it keeps failing, start it with \`notre serve\`.`,
    )
  }
}
