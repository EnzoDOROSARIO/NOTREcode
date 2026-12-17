import { type ApprovalIssuerShape } from '@notrecode/kernel/approval'
import { claimApprovalIssuer } from '@notrecode/kernel/approval-claim'
import { KernelHandle, type KernelShape } from '@notrecode/kernel/kernel-service'
import { processState } from '@notrecode/kernel/process-state'
import { Effect, Option } from 'effect'

/**
 * The approval issuer the kernel gave the mcp plugin's setup, by kernel. The MCP server is a transport started outside
 * any plugin (`notre mcp serve`), so it finds the issuer here when the user approves a call through elicitation. Not
 * exported from the package: nothing else can reach it.
 */
const issuers = processState({ key: '@notrecode/mcp/approval-issuer#issuers', make: () => new WeakMap<KernelShape, ApprovalIssuerShape>() })

export const approvalIssuerFor = (kernel: KernelShape): ApprovalIssuerShape | undefined => issuers.get(kernel)

/** Claims the issuer during the plugin's setup and records it once the kernel is live. */
export const recordApprovalIssuer = Effect.gen(function* () {
  const claimed = yield* claimApprovalIssuer
  if (Option.isNone(claimed)) return
  const handle = yield* KernelHandle
  yield* Effect.forkScoped(Effect.flatMap(handle.ready, kernel => Effect.sync(() => issuers.set(kernel, claimed.value))))
})
