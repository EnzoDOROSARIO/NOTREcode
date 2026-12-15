import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsList, runsStart } from '@notrecode/runs'
import { Effect } from 'effect'
import { detailOf, live, spawns, threadWith, withSession } from './harness.ts'

/**
 * A model id names the runtime that runs it, with the real Claude Code and Codex runtimes on their fake CLIs. Seen live:
 * subagent threads asked for `claude-code/claude-opus-5-5` ran on codex and failed at once ("codex cannot run …").
 */
describe('a model id picks its runtime', () => {
  live(
    'agent.run with a claude-code model and no agent runs on claude-code',
    () =>
      withSession('both', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          const run = yield* kernel.invoke(agentRun, { threadId, model: 'claude-code/claude-opus-5-5', wait: true })
          const detail = yield* detailOf(run.runId)
          assert.strictEqual(detail.kind, 'agent.external.claude-code')
          assert.strictEqual(detail.state, 'completed', detail.reason ?? '')
        }),
      ),
    spawns(1),
  )

  live(
    "an explicit agent asked for another runtime's model is refused at the call, with the command that runs it",
    () =>
      withSession('both', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          const refused = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', model: 'claude-code/claude-opus-5-5', wait: true }).pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'OperationDenied')
          assert.include(String('reason' in refused ? refused.reason : refused.message), `"agent":"claude-code","model":"claude-code/claude-opus-5-5"`)
          assert.lengthOf(yield* kernel.invoke(runsList, { kind: 'agent.external.codex' }), 0, 'no codex run was started to fail')

          // runs.start of a codex turn (a fan-out child) with that model is refused the same way.
          const parent = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
          const turn = (yield* detailOf(parent.runId)).input
          const child = yield* kernel
            .invoke(runsStart, {
              kind: 'agent.external.codex',
              input: typeof turn === 'object' && turn !== null && !Array.isArray(turn) ? { ...turn, model: 'claude-code/claude-opus-5-5' } : turn,
              threadId,
              parentRunId: parent.runId,
            })
            .pipe(Effect.flip)
          assert.strictEqual(child._tag, 'OperationDenied')
        }),
      ),
    spawns(2),
  )
})
