import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsKinds } from '@notrecode/runs'
import { Effect } from 'effect'
import { live, spawns, threadWith, withSession } from './harness.ts'

/** A trigger the owner set up: it fires in-process, with no grant, as an automation participant. */
const ownerTrigger: Participant = { id: 'trigger:nightly', kind: 'automation' }
const asTrigger = withInvocation({ participant: ownerTrigger, scope: {}, correlationId: 'trigger:nightly:1' })

/**
 * An external agent CLI turn runs on the owner's subscription login, so its run kind is owner-only: what the owner
 * started (a trigger, an agent, a scheduled task) runs it, and a grant never does, even one that names `agent.run`.
 */
describe('external agent CLI turns are the owner’s', () => {
  live(
    'every external agent kind is owner-only, and a trigger the owner set up starts one',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const external = (yield* kernel.invoke(runsKinds, {})).filter(entry => entry.kind.startsWith('agent.external.'))
          assert.isNotEmpty(external)
          assert.deepStrictEqual(
            external.filter(entry => entry.ownerOnly !== true).map(entry => entry.kind),
            [],
          )
          const turn = kernel.invoke(agentRun, { threadId: yield* threadWith('a nightly task'), agent: 'claude-code', wait: true })
          assert.strictEqual((yield* turn.pipe(asTrigger)).state, 'completed')
        }),
      ),
    spawns(1),
  )

  live(
    'a grant-rooted call is refused before the CLI starts, naming who can run it',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('a task from a paired device')
          const refused = yield* Effect.flip(
            kernel
              .invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
              .pipe(Effect.provideService(CallerGrant, new Set(['agent.run', 'runs.start', 'messages.send']))),
          )
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, 'owner-only')
          assert.include(refused.reason, 'the installation owner, or a trigger, agent or task the owner started')
        }),
      ),
    spawns(0),
  )
})
