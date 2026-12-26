import type { Schema } from 'effect'
import { fingerprint } from './fingerprint.ts'
import type { ApprovalRequest } from './run-schemas.ts'
import type { ApprovalRequestInput } from './run-scope.ts'

/**
 * What an approval binds to (multiplayer M6): the tool, its arguments and the directory it runs in. An approve carries
 * it back, so a decision made on one request never lets another one run. Collisions are not a threat here: the server
 * computes the digest and the page only echoes it.
 */
export const approvalDigest = (request: { readonly tool: string; readonly input: Schema.Json; readonly cwd: string | null }): string =>
  fingerprint({ tool: request.tool, input: request.input, cwd: request.cwd })

/** What the wait stores of the call it is for: what the card shows and the digest, never the arguments. */
export const approvalRequestOf = (request: ApprovalRequestInput): ApprovalRequest => ({
  tool: request.tool,
  agent: request.agent,
  cwd: request.cwd,
  account: request.account ?? null,
  ...(request.callId === undefined ? {} : { callId: request.callId }),
  digest: approvalDigest(request),
  ...(request.once === true ? { once: true as const } : {}),
})
