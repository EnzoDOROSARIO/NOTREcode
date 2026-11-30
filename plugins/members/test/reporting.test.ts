import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { Effect, Exit } from 'effect'
import { membersAdd, membersList, membersUpdate, orgsCreate } from '../src/contracts.ts'
import { database, membersKernel, root } from './harness.ts'

describe('organization reporting lines', () => {
  it.effect('lists reporting lines and rejects cycles', () =>
    Effect.gen(function* () {
      const kernel = yield* membersKernel()
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      for (const participant of ['agent-a', 'agent-b']) {
        yield* kernel.invoke(membersAdd, { org: 'acme', participant, role: 'member', source: 'agent' }).pipe(withInvocation(root))
      }
      yield* kernel.invoke(membersUpdate, { org: 'acme', participant: 'agent-b', role: 'member', reportsTo: 'agent-a' }).pipe(withInvocation(root))
      const members = yield* kernel.invoke(membersList, { org: 'acme' }).pipe(withInvocation(root))
      assert.strictEqual(members.find(member => member.participant === 'agent-b')?.reportsTo, 'agent-a')
      const cycle = yield* Effect.exit(
        kernel.invoke(membersUpdate, { org: 'acme', participant: 'agent-a', role: 'member', reportsTo: 'agent-b' }).pipe(withInvocation(root)),
      )
      assert.isTrue(Exit.isFailure(cycle))
      if (Exit.isFailure(cycle)) assert.include(JSON.stringify(cycle.cause), 'MembersFailure')
    }).pipe(Effect.provide(database)),
  )
})
