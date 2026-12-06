import { assert, describe, it } from '@effect/vitest'
import { adminOperations, clientOperations, exposureOf, guestExposure, guestOperations, uiOperations } from '../src/index.ts'

/**
 * The invites family's exposure, pinned as data (invite-collab §2.7): creating, listing and revoking an invitation is a
 * thread header action a full client reaches and a `@default` token never does; `invites.audit` names who acted and is
 * the read that starts at `@admin` (executor rule 11); a guest reaches none of them, it is what an invitation created.
 * Editing a list here is a permission change, not a feature.
 */
const manageFamily = ['invites.create', 'invites.list', 'invites.revoke', 'invites.link', 'invites.reset'] as const
/** Declared with the guest ceiling (C1); the operation lands with the installation target (C4b). */
const accept = 'invites.accept'

const invitesIn = (operations: ReadonlyArray<string>) => operations.filter(operation => operation.startsWith('invites.'))

describe('invites exposure', () => {
  it('serves creating, listing and revoking to a full client, and never to a @default token', () => {
    assert.deepStrictEqual(invitesIn([...uiOperations]), [...manageFamily, accept])
    for (const operation of manageFamily) {
      assert.notInclude([...clientOperations], operation, `${operation} manages access, so a @default token is refused`)
      assert.include(exposureOf(['@default', '@ui']), operation, `a full client serves ${operation}`)
    }
  })

  it('keeps invites.audit on @admin: it names who acted, like every read of other people’s sessions', () => {
    assert.deepStrictEqual(invitesIn([...adminOperations]), ['invites.audit'])
    assert.notInclude(exposureOf(['@default']), 'invites.audit')
    assert.notInclude(exposureOf(['@default', '@ui']), 'invites.audit')
    assert.include(exposureOf(['@default', '@admin']), 'invites.audit')
  })

  it('gives a guest no invitation operation at all: an invitation is what made it a guest', () => {
    for (const operation of [...manageFamily, 'invites.audit', accept]) {
      assert.notInclude([...guestOperations], operation, `a guest must be refused ${operation}`)
      assert.notInclude(exposureOf([guestExposure]), operation, `${operation} is outside the @guest ceiling`)
    }
    assert.deepStrictEqual(invitesIn([...guestOperations]), [])
  })
})
