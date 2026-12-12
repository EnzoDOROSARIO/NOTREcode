import { Context, Effect, Option } from 'effect'
import type { ApprovalIssuerShape } from './approval.ts'

interface IssuerClaim {
  readonly take: () => ApprovalIssuerShape | undefined
}

/** Set by the kernel in the setup of each trusted plugin; closed when that setup ends. Not exported from the package. */
export const IssuerClaimRef = Context.Reference<IssuerClaim>('notrecode/ApprovalIssuerClaim', { defaultValue: () => ({ take: () => undefined }) })

/** A claim that hands out `issuer` once, and only until `close`: fibers a setup forks inherit it already spent. */
export const makeIssuerClaim = (issuer: ApprovalIssuerShape) => {
  let open = true
  const claim: IssuerClaim = {
    take: () => {
      if (!open) return undefined
      open = false
      return issuer
    },
  }
  return { claim, close: Effect.sync(() => (open = false)) }
}

/**
 * The capability to mint grants, for a plugin setup. The kernel offers it only to the setups of the plugins its
 * composition root names in `approvalIssuers`, once per setup and only while the setup runs; everywhere else (another
 * plugin, a contribution at call time, a fiber the setup forked) it is `None`, so no other plugin can approve its own calls.
 */
export const claimApprovalIssuer: Effect.Effect<Option.Option<ApprovalIssuerShape>> = Effect.map(Effect.service(IssuerClaimRef), claim =>
  Option.fromNullishOr(claim.take()),
)
