import { Context, Effect } from 'effect'

/**
 * A human's answer to one `Ask` verdict. While it is in context, an `Ask` on the same operation with the same input
 * is admitted, so an approved call keeps its own participant (the agent) instead of re-running as the approver.
 * `Deny` verdicts still win.
 */
export interface ApprovalGrant {
  readonly operationId: string
  /** `JSON.stringify` of the approved input: a grant never covers a different call. */
  readonly input: string
  readonly by: string
}

export const CurrentApproval = Context.Reference<ApprovalGrant | undefined>('maocode/CurrentApproval', { defaultValue: () => undefined })

export const withApproval =
  (grant: ApprovalGrant) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, CurrentApproval, grant)
