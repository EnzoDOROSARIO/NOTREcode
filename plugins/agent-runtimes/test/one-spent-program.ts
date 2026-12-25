import { agentExternalAccount, agentExternalAccountFailed, agentExternalRoom, ExternalAccountUnavailable } from '@notrecode/agent-runtime-contracts/accounts'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'

/** Claude Code has no account with room until the reset an hour away; every other program has. */
export const oneSpentProgram = (input: { readonly profiles: string; readonly resetAt: number }) =>
  definePlugin({
    id: 'fixture-accounts',
    version: '1.0.0',
    operations: [agentExternalAccount, agentExternalAccountFailed, agentExternalRoom],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'spent',
        run: request =>
          Effect.gen(function* () {
            if (request.agent !== 'claude-code') return { account: 'roomy', environment: {} }
            if (request.strictQuota === true || request.exclude.includes('exhausted'))
              return yield* new ExternalAccountUnavailable({
                agent: request.agent,
                message: `every ${request.agent} account is spent`,
                hint: 'Wait for that reset.',
                resetAt: input.resetAt,
              })

            return { account: 'exhausted', environment: { CLAUDE_CONFIG_DIR: `${input.profiles}/exhausted` } }
          }),
      }),
      contribute(agentExternalRoom).impl({
        name: 'room',
        run: ({ agent }) => Effect.succeed(agent === 'claude-code' ? { waitsUntil: input.resetAt, proven: false } : { waitsUntil: null, proven: true }),
      }),
      contribute(agentExternalAccountFailed).impl({ name: 'refused', run: () => Effect.succeed({ retry: true }) }),
    ]),
  })
