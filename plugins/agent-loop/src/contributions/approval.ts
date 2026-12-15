import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { runsApprove } from '@notrecode/runs/contracts'
import { Effect } from 'effect'
import type { ContributionDomain } from './sources.ts'

/** An agent that may call `runs.approve` would approve its own tool calls; approvals come from people. */
export const approvalDomain: ContributionDomain = {
  file: 'approval.ts',
  order: 19,
  build: () =>
    Effect.succeed([
      contribute(runsApprove).admit({
        name: 'humans-approve',
        guard: () =>
          Effect.map(Effect.service(CurrentInvocation), invocation =>
            invocation.participant.kind === 'agent' ? Verdict.deny('agents cannot approve runs; ask the user to approve it with runs.approve') : Verdict.allow,
          ),
      }),
    ]),
}
