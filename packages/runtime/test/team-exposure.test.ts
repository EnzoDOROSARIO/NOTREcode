import { assert, describe, it } from '@effect/vitest'
import { operations } from '@notrecode/team/contracts'
import { adminOperations, clientOperations, exposureOf, guestOperations, uiOperations } from '../src/index.ts'

/**
 * Pins the group of every team operation (rule 11, own commit): a roster names teammates, their installation keys, their
 * urls and the threads they see, and `team.resolve` maps a public commit to a thread. So the family starts in `@admin`,
 * and the peer-served `team.peer.*` operations stay in no group at all: only the federation allowlist reaches them.
 *
 * Reading the family from the contracts means an operation added later fails here instead of landing ungrouped.
 */
const family = operations.map(operation => operation.id)

describe('team exposure', () => {
  it('serves every team operation to @admin, except the two peers reach through federation', () => {
    const admin = new Set(exposureOf(['@admin']))
    for (const operation of family) {
      if (operation.startsWith('team.peer.')) continue
      assert.include(adminOperations, operation, `${operation} changes or reveals team state, so it stays @admin`)
      assert.include(admin, operation, `@admin serves ${operation}`)
    }
  })

  it('never lets a @default client, the UI or a guest reach a team operation', () => {
    for (const operation of family) {
      assert.notInclude(clientOperations, operation, `${operation} is not a plain client read`)
      assert.notInclude(uiOperations, operation, `${operation} is not a UI read`)
      assert.notInclude(guestOperations, operation, `${operation} is never a guest's`)
      assert.notInclude(exposureOf(['@default']), operation, `a paired device must not reach ${operation}`)
      assert.notInclude(exposureOf(['@default', '@ui']), operation, `a full client reaches ${operation} only as @admin`)
    }
  })

  it('keeps the peer operations out of every group, so only the federation allowlist reaches them', () => {
    const grouped = new Set([...clientOperations, ...uiOperations, ...adminOperations, ...guestOperations])
    for (const operation of family.filter(id => id.startsWith('team.peer.')))
      assert.isFalse(grouped.has(operation), `${operation} is served to peers, never to a client token`)
  })
})
