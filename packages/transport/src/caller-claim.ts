import { OperationDenied } from '@notrecode/kernel/errors'
import type { Participant, ScopeChain } from '@notrecode/kernel/invocation'
import { Option, Result, Schema } from 'effect'
import type { Authenticated } from './authenticate.ts'

/**
 * What a command run from an agent's shell says about itself: the agent, and the thread its turn runs in. The command
 * holds the owner's token (it runs in the owner's installation), so without the claim everything it asks arrives as the
 * owner in person. The claim only ever narrows: the call runs as that agent on behalf of the token's participant.
 */
const CallerClaim = Schema.Struct({
  agent: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  thread: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
})
export type CallerClaim = typeof CallerClaim.Type

/** Who a claimed call runs as; the credential that vouches for the connection stays `Authenticated`. */
export interface ClaimedCaller {
  readonly participant: Participant
  readonly scope: ScopeChain
}

/** The address parameter that carries the claim: the one place a call and a socket upgrade share (a browser-style socket sets no header). */
const parameter = 'caller'

const decodeClaim = Schema.decodeUnknownOption(Schema.fromJsonString(CallerClaim))

const refusal = 'transport/caller'

export class CallerClaims {
  /** `url` with the claim in its query; every other parameter stays. */
  static readonly at = (url: string, claim: CallerClaim): string => {
    const address = new URL(url)
    address.searchParams.set(parameter, JSON.stringify(claim))
    return address.toString()
  }

  /**
   * The caller a request's address names, `None` when it names none. A claim is refused, never ignored, when the token is
   * not the owner's, when it does not decode or comes twice, when it borrows the owner's own id, or when it leaves the
   * thread the token is held to: ignoring it would run the call with the owner's standing.
   */
  static readonly of = (options: { readonly url: string; readonly authenticated: Authenticated }): Result.Result<Option.Option<ClaimedCaller>, string> => {
    // Only the query is parsed: the rest of a request's address is the peer's, and `new URL` throws on a malformed one.
    const query = options.url.indexOf('?')
    const stated = query === -1 ? [] : new URLSearchParams(options.url.slice(query)).getAll(parameter)
    if (stated.length === 0) return Result.succeedNone
    const { participant, scope, owner } = options.authenticated
    if (owner !== true) return Result.fail("only the owner's token may name the agent that calls")
    const claim = stated.length === 1 ? decodeClaim(stated[0]) : Option.none<CallerClaim>()
    if (Option.isNone(claim)) return Result.fail('the agent this call names does not decode')
    const { agent, thread } = claim.value
    if (agent === participant.id) return Result.fail("an agent cannot call under the owner's own name")
    if (scope.thread !== undefined && scope.thread !== thread) return Result.fail("the call names another thread than its token's")

    return Result.succeedSome({
      participant: { id: agent, kind: 'agent', onBehalfOf: participant },
      scope: thread === undefined ? scope : { ...scope, thread },
    })
  }

  /** The refusal of a call whose claim does not hold. */
  static readonly refused = (operationId: string, reason: string) =>
    new OperationDenied({ operationId, by: refusal, reason, hint: 'Use the tool of the same name on your MCP server, or ask the person to run this command.' })

  /** The refusal of an owner-only operation: the server does serve it, to the person alone. */
  static readonly ownerOnly = (operationId: string) =>
    new OperationDenied({
      operationId,
      by: refusal,
      reason: `only the owner in person may call ${operationId}, not an agent acting for them`,
      hint: 'Ask the person to do this.',
    })
}
