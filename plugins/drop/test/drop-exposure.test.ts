import { assert, describe, it } from '@effect/vitest'
import type { Audience } from '@notrecode/kernel/operation'
import { operations } from '../src/contracts.ts'

/** The drop operations one exposure audience reaches, read from each operation's declared exposure. */
const dropExposure = (audience: Audience | 'tools') =>
  audience === 'tools'
    ? []
    : operations
        .filter(operation => operation.exposure?.includes(audience) === true)
        .map(operation => operation.id)
        .sort()

const guest = ['drop.keys.get', 'drop.keys.register', 'drop.list', 'drop.open', 'drop.send', 'drop.watch']

describe('Drop exposure', () => {
  it('limits guests to sending within their thread and receiving their own drops', () => {
    assert.deepStrictEqual(dropExposure('guest'), guest)
  })

  it('gives a paired client target discovery, decline and revoke, but not secret import or installation audit', () => {
    assert.deepStrictEqual(dropExposure('default'), [...guest, 'drop.decline', 'drop.revoke', 'drop.targets'].sort())
    assert.deepStrictEqual(dropExposure('ui'), ['drop.accept'])
    assert.deepStrictEqual(dropExposure('admin'), ['drop.audit'])
    assert.deepStrictEqual(dropExposure('tools'), [])
  })
})
