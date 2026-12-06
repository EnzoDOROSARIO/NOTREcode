import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, type Invocation, type KernelShape, withInvocation } from '@maocode/kernel'
import { threadsPlugin } from '@maocode/threads'
import { Effect, Exit, Schema } from 'effect'
import { type ApprovalPolicy, membersAdd, orgsCreate, type Right, threadsAccess, threadsApprovalsSet, threadsShare, threadsUnshare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, createThread, database, root } from './harness.ts'

/**
 * Multiplayer permission modes (plans/work/multiplayer.md D38): the person who shares a thread keeps full access, as
 * locally; a workspace change an agent makes in a turn someone else started asks first, by the thread's policy —
 * `everyone` (every other person's turn asks), `by-role` (the default: a turn asks unless its person may approve it
 * themselves) or `nobody`.
 */

/** A workspace-changing tool, by the id the approval policy guards (tools-core's `fs.write`). */
const fsWrite = defineOperation({
  id: 'fs.write',
  kind: 'mutation',
  input: Schema.Struct({ path: Schema.String, content: Schema.String }),
  output: Schema.Struct({ written: Schema.Boolean }),
})

const fixtureTools = definePlugin({
  id: 'fixture-fs',
  version: '1.0.0',
  operations: [fsWrite],
  setup: Effect.succeed([contribute(fsWrite).impl({ name: 'fixture', run: () => Effect.succeed({ written: true }) })]),
})

/** The agent's call in a turn `person` started on `thread`, as the agent loop makes it. */
const agentFor = (person: Invocation, thread: string): Invocation => ({
  participant: { id: 'agent:builder', kind: 'agent', onBehalfOf: person.participant },
  scope: { thread },
  correlationId: `turn-${person.participant.id}`,
})

const human = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })
const pair = human('guest:inv_m:1')
const reviewer = human('guest:inv_r:1')

const write = (kernel: KernelShape, who: Invocation) => Effect.exit(kernel.invoke(fsWrite, { path: 'notes.txt', content: 'plan' }).pipe(withInvocation(who)))

const asked = (exit: Exit.Exit<unknown, unknown>) => Exit.isFailure(exit) && JSON.stringify(exit.cause).includes('ApprovalRequired')

const share = (kernel: KernelShape, thread: string, rights: ReadonlyArray<Right>, with_: string) =>
  kernel.invoke(threadsShare, { thread, with: with_, rights }).pipe(withInvocation(root))

const setUp = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, fixtureTools, makeMembersPlugin({ owners: ['root'] })])
  const thread = (yield* createThread(kernel, root, 'Retries')).id
  yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
  yield* share(kernel, thread, ['read', 'queue', 'steer', 'approve'], 'guest:inv_r:*')
  const setPolicy = (policy: ApprovalPolicy) => kernel.invoke(threadsApprovalsSet, { thread, policy }).pipe(withInvocation(root))
  return { kernel, thread, setPolicy }
})

describe('who must approve agent changes in a shared thread (multiplayer D38)', () => {
  it.effect('by role, the default: a pair who cannot approve is asked, a reviewer who can is not, the sharer never', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* setUp
      assert.strictEqual((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(root))).approvals, 'by-role')
      assert.isTrue(asked(yield* write(kernel, agentFor(pair, thread))), "the pair's turn asks before it writes")
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(reviewer, thread))), "the reviewer's turn writes: they could approve it themselves")
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(root, thread))), "the sharer's turn writes as it would locally")
      assert.isTrue(Exit.isSuccess(yield* write(kernel, root)), 'a person calling the tool directly is not an agent change')
    }).pipe(Effect.provide(database)),
  )

  it.effect('everyone: every other person’s turn asks, the sharer’s still runs', () =>
    Effect.gen(function* () {
      const { kernel, thread, setPolicy } = yield* setUp
      assert.strictEqual((yield* setPolicy('everyone')).approvals, 'everyone')
      assert.isTrue(asked(yield* write(kernel, agentFor(pair, thread))))
      assert.isTrue(asked(yield* write(kernel, agentFor(reviewer, thread))), 'an approver’s own turn asks too')
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(root, thread))), 'the sharer keeps full access')
    }).pipe(Effect.provide(database)),
  )

  it.effect('nobody: everyone’s turn runs like the sharer’s', () =>
    Effect.gen(function* () {
      const { kernel, thread, setPolicy } = yield* setUp
      yield* setPolicy('nobody')
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(pair, thread))))
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(reviewer, thread))))
    }).pipe(Effect.provide(database)),
  )

  it.effect('in an organization, the member who created the thread is its sharer; a teammate who cannot approve is asked', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, fixtureTools, makeMembersPlugin({ owners: ['root'] })])
      yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'member' }).pipe(withInvocation(root))
      const thread = (yield* createThread(kernel, alice, 'Deploy')).id
      // Private, so bob's member role adds nothing: his grant alone decides what he may do there.
      yield* kernel.invoke(threadsUnshare, { thread }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsShare, { thread, with: 'bob', rights: ['read', 'queue', 'steer'] }).pipe(withInvocation(alice))
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(alice, thread))), 'the creator shares it and keeps full access')
      assert.isTrue(asked(yield* write(kernel, agentFor(bob, thread))), 'bob’s grant has no approve: his turn asks')
    }).pipe(Effect.provide(database)),
  )

  it.effect('only a person who manages the thread changes its policy, never an agent', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* setUp
      const byGuest = yield* Effect.exit(kernel.invoke(threadsApprovalsSet, { thread, policy: 'nobody' }).pipe(withInvocation(reviewer)))
      assert.isTrue(Exit.isFailure(byGuest), 'a guest without manage is refused')
      const byAgent = yield* Effect.exit(kernel.invoke(threadsApprovalsSet, { thread, policy: 'nobody' }).pipe(withInvocation(agentFor(root, thread))))
      assert.isTrue(Exit.isFailure(byAgent), 'an agent acting for the sharer is refused: a person decides who approves')
      assert.strictEqual((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(bob))).approvals, 'by-role')
    }).pipe(Effect.provide(database)),
  )
})
