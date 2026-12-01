import { assert, describe, it } from '@effect/vitest'
import { adminOperations, clientOperations, exposureOf, guestOperations, uiOperations } from '../src/index.ts'

describe('members hiring exposure', () => {
  it('serves the hiring read and the hire to @default and keeps setting the policy @admin', () => {
    for (const operation of ['orgs.hiring.get', 'members.hire']) assert.include(exposureOf(['@default']), operation, `@default serves ${operation}`)
    assert.include(adminOperations, 'orgs.hiring.set')
    assert.notInclude(exposureOf(['@default']), 'orgs.hiring.set', 'a paired device must not turn hiring approval off')
  })

  it('never lets a guest or the UI-only token reach a hiring operation', () => {
    for (const operation of ['orgs.hiring.get', 'orgs.hiring.set', 'members.hire']) {
      assert.notInclude(guestOperations, operation, `${operation} is never a guest's`)
      assert.notInclude(uiOperations, operation, `${operation} is not a UI read`)
    }
    assert.notInclude(clientOperations, 'orgs.hiring.set')
  })
})
