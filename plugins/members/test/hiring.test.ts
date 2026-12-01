import { assert, describe, it } from '@effect/vitest'
import { type InvokeError, withInvocation } from '@maocode/kernel'
import { Effect, Exit } from 'effect'
import {
  type MembersFailure,
  membersAdd,
  membersDecide,
  membersHire,
  membersList,
  membersRequests,
  orgsCreate,
  orgsHiringGet,
  orgsHiringSet,
} from '../src/contracts.ts'
import { alice, bob, database, membersKernel, root } from './harness.ts'

const why = (error: MembersFailure | InvokeError) => (error._tag === 'MembersFailure' ? error.reason : error._tag)

describe('hiring agents into an organization', () => {
  it.effect('with hiring on approval an admin files a hire request an owner decides; members.add of an agent is refused', () =>
    Effect.gen(function* () {
      const kernel = yield* membersKernel()
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'admin' }).pipe(withInvocation(root))
      const policy = yield* Effect.exit(kernel.invoke(orgsHiringGet, { org: 'acme' }).pipe(withInvocation(alice)))
      assert.strictEqual(Exit.isSuccess(policy) ? policy.value.policy : String(policy), 'open')
      yield* kernel.invoke(orgsHiringSet, { org: 'acme', policy: 'approval' }).pipe(withInvocation(root))

      const refused = yield* Effect.flip(
        kernel.invoke(membersAdd, { org: 'acme', participant: 'agent-x', role: 'member', source: 'agent' }).pipe(withInvocation(alice)),
      )
      assert.strictEqual(why(refused), 'forbidden')
      assert.include(JSON.stringify(refused), 'mao members hire acme agent-x --role member')

      const request = yield* kernel.invoke(membersHire, { org: 'acme', participant: 'agent-x', role: 'member' }).pipe(withInvocation(alice))
      assert.deepInclude(request, { kind: 'hire', state: 'pending', participant: 'agent-x', role: 'member', requestedBy: 'alice' })
      assert.isFalse(
        (yield* kernel.invoke(membersList, { org: 'acme' }).pipe(withInvocation(root))).some(member => member.participant === 'agent-x'),
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(membersRequests, { org: 'acme' }).pipe(withInvocation(alice))).map(each => each.id),
        [request.id],
      )

      const byAdmin = yield* Effect.flip(
        kernel.invoke(membersDecide, { request: request.id, allow: true, confirm: true }).pipe(withInvocation(alice)),
      )
      assert.strictEqual(why(byAdmin), 'forbidden')
      const decided = yield* kernel.invoke(membersDecide, { request: request.id, allow: true, confirm: true }).pipe(withInvocation(root))
      assert.deepInclude(decided.membership, { participant: 'agent-x', role: 'member', source: 'agent', addedBy: 'root' })
    }).pipe(Effect.provide(database)),
  )

  it.effect('open hiring admits at once; only an owner sets the policy and a viewer hires nobody', () =>
    Effect.gen(function* () {
      const kernel = yield* membersKernel()
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'admin' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
      const hired = yield* Effect.exit(kernel.invoke(membersHire, { org: 'acme', participant: 'agent-y', role: 'member' }).pipe(withInvocation(alice)))
      assert.strictEqual(Exit.isSuccess(hired) ? hired.value.state : String(hired), 'allowed')
      assert.deepInclude(
        (yield* kernel.invoke(membersList, { org: 'acme' }).pipe(withInvocation(root))).find(member => member.participant === 'agent-y'),
        { role: 'member', source: 'agent' },
      )
      assert.strictEqual(
        why(yield* Effect.flip(kernel.invoke(orgsHiringSet, { org: 'acme', policy: 'approval' }).pipe(withInvocation(alice)))),
        'forbidden',
      )
      assert.strictEqual(
        why(yield* Effect.flip(kernel.invoke(membersHire, { org: 'acme', participant: 'agent-z', role: 'member' }).pipe(withInvocation(bob)))),
        'forbidden',
      )
    }).pipe(Effect.provide(database)),
  )
})
