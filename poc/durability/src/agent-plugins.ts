import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { contribute, definePlugin, Verdict } from '@maocode/kernel'
import { Duration, Effect } from 'effect'
import { modelsInvoke, toolsExecute } from './operations.ts'

/** Each line carries its idempotency key, so a re-executed append can see that it already happened. */
const appendOnce = (input: typeof toolsExecute.input.Type) =>
  Effect.sync(() => {
    const already =
      existsSync(input.path) &&
      readFileSync(input.path, 'utf8')
        .split('\n')
        .some(line => line.startsWith(`${input.idempotencyKey}\t`))
    if (already) return { idempotencyKey: input.idempotencyKey, outcome: 'reconciled' as const }
    appendFileSync(input.path, `${input.idempotencyKey}\t${input.line}\n`)
    return { idempotencyKey: input.idempotencyKey, outcome: 'appended' as const }
  })

export const agentPlugin = (options: { readonly version?: string; readonly modelLatency?: Duration.Input } = {}) =>
  definePlugin({
    id: 'agent-basics',
    version: options.version ?? '1.0.0',
    operations: [modelsInvoke, toolsExecute],
    setup: Effect.succeed([
      contribute(modelsInvoke).impl({
        name: 'stub-model',
        strength: 'default',
        run: input =>
          Effect.as(Effect.sleep(options.modelLatency ?? Duration.zero), {
            text: input.phase === 'plan' ? `plan for ${input.prompt}` : `done: ${input.prompt}`,
            steps:
              input.phase === 'plan'
                ? input.prompt
                    .split(',')
                    .map(step => step.trim())
                    .filter(step => step.length > 0)
                    .map(step => ({ key: step, line: step }))
                : [],
          }),
      }),
      contribute(toolsExecute).impl({ name: 'append-line', strength: 'default', run: appendOnce }),
    ]),
  })

export const approvalPolicyPlugin = definePlugin({
  id: 'approval-policy',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(toolsExecute).admit({
      name: 'deploy-needs-human',
      guard: input => Effect.succeed(input.line.includes('deploy') && input.approvedBy === null ? Verdict.ask('deploy needs a human approval') : Verdict.allow),
    }),
  ]),
})
