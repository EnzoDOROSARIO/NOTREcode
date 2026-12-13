import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { awaitApproval, runKind, runsApprove, runsGet, runsList, runsPlugin, runsStart } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Schema } from 'effect'
import { membersAdd, orgsCreate } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, carol, createThread, database, root } from './harness.ts'

const approvalKind = definePlugin({
  id: 'fixture-approval',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.approval',
      description: 'Waits for a human approval, then completes.',
      input: Schema.Struct({ label: Schema.String }),
      output: Schema.Struct({ label: Schema.String }),
      run: input => Effect.as(awaitApproval(`approve ${input.label}`), input),
    }),
  ),
})

describe('members on runs', () => {
  it.live('a viewer follows a run but cannot approve it; a non-member cannot see it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), approvalKind, makeMembersPlugin({ owners: ['root'] })])
      yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
      const thread = yield* createThread(kernel, alice)
      const run = yield* kernel.invoke(runsStart, { kind: 'fixture.approval', input: { label: 'ship' }, threadId: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(run.state, 'waitingApproval')

      assert.strictEqual((yield* kernel.invoke(runsGet, { runId: run.runId }).pipe(withInvocation(bob))).state, 'waitingApproval', 'the viewer reads the run')
      const refused = yield* Effect.flip(kernel.invoke(runsApprove, { runId: run.runId }).pipe(withInvocation(bob)))
      assert.isTrue(refused._tag === 'OperationDenied' && refused.reason.includes('role viewer in acme does not allow runs.approve'), JSON.stringify(refused))
      const hidden = yield* Effect.flip(kernel.invoke(runsGet, { runId: run.runId }).pipe(withInvocation(carol)))
      assert.strictEqual(hidden._tag, 'OperationDenied')
      assert.lengthOf(yield* kernel.invoke(runsList, {}).pipe(withInvocation(carol)), 0, 'the run list leaves out runs of threads carol cannot read')

      const approved = yield* kernel.invoke(runsApprove, { runId: run.runId }).pipe(withInvocation(alice))
      assert.isTrue(approved.recorded)
    }).pipe(Effect.provide(database)),
  )
})
