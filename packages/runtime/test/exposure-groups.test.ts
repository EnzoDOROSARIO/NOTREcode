import { assert, describe, it } from '@effect/vitest'
import { adminOperations, clientOperations, exposureOf, uiOperations } from '../src/index.ts'

/**
 * Pins the exposure group of the operations the UI reads (plans/ui-parity.md W0, lead decision): a group edit that
 * widens what a `@default` client sees fails here instead of exposing anything, and a refactor that drops a read the
 * owner's UI needs fails on the @ui half. Any change to this file is a permission change, not a feature.
 */
describe('exposure groups the web UI depends on', () => {
  it('serves traces to @admin only: a stored span carries tool inputs, paths and payloads', () => {
    const plain = exposureOf(['@default'])
    const admin = exposureOf(['@admin'])
    for (const operation of ['traces.list', 'traces.get']) {
      assert.notInclude(plain, operation, `${operation} reveals run payloads, so a @default client must not reach it`)
      assert.notInclude(exposureOf(['@default', '@ui']), operation, `${operation} is not a full-tab read either`)
      assert.include(admin, operation, `@admin serves ${operation}`)
    }
  })

  it('serves installation.info to a full client (@ui), not to a @default token', () => {
    assert.notInclude(exposureOf(['@default']), 'installation.info', 'installation.info is a full client read')
    assert.include(exposureOf(['@default', '@ui']), 'installation.info', 'the UI names this installation')
  })

  it('keeps the device family on @admin, with devices.self the one read a paired device has', () => {
    const plain = exposureOf(['@default'])
    const admin = exposureOf(['@admin'])
    for (const operation of ['devices.list', 'devices.pair', 'devices.confirm', 'devices.revoke']) {
      assert.notInclude(plain, operation, `${operation} stays @admin`)
      assert.include(admin, operation, `@admin serves ${operation}`)
    }
    assert.include(plain, 'devices.self', 'a paired device sees itself')
  })

  it('names each operation in one group only, so a read is never widened by an overlap', () => {
    const groups = { '@default': clientOperations, '@ui': uiOperations, '@admin': adminOperations }
    for (const [name, operations] of Object.entries(groups)) {
      assert.deepStrictEqual(operations.length, new Set(operations).size, `${name} lists an operation twice`)
    }
    const seen = new Map<string, string>()
    for (const [name, operations] of Object.entries(groups))
      for (const operation of operations) {
        const other = seen.get(operation)
        assert.isUndefined(other, `${operation} is in both ${String(other)} and ${name}`)
        seen.set(operation, name)
      }
  })
})
