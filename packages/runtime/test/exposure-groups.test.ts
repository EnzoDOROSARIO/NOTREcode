import { assert, describe, it } from '@effect/vitest'
import { adminOperations, clientOperations, exposureOf, guestExposure, toolsExposure, uiOperations } from '../src/index.ts'

/**
 * Whether a credential carrying these exposure groups reaches an operation, as the transport decides it: the expanded
 * set holds it, else `ensureExposed` answers `OperationDenied` (`packages/transport/src/exposure.ts`).
 */
const mayCall = (groups: ReadonlyArray<string>, operation: string) => exposureOf(groups).includes(operation)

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

  it('serves the Workspaces and Checkpoints panel reads to a full client, never to a @default token', () => {
    const plain = exposureOf(['@default'])
    const ui = exposureOf(['@default', '@ui'])
    for (const operation of ['workspaces.get', 'workspaces.diff', 'checkpoints.list', 'checkpoints.diff']) {
      assert.notInclude(plain, operation, `${operation} reads a workspace's tree or a thread's past: not a @default read`)
      assert.include(ui, operation, `the panel the owner opens reads ${operation}`)
    }
    // The writes in the same family stay with the owner: a client token cannot branch or delete a workspace, or rewind.
    for (const operation of ['workspaces.create', 'workspaces.integrate', 'workspaces.remove', 'checkpoints.rewind']) {
      assert.notInclude(ui, operation, `${operation} stays @admin`)
      assert.include(exposureOf(['@admin']), operation, `@admin serves ${operation}`)
    }
  })

  /**
   * Storing, deleting and listing the stores reveals where keys live on this machine, and `secrets.set` writes a
   * credential: `@admin` only, for a client token, a full UI token and the tool channel alike. The internal seams
   * (`secrets.lookup`, `secrets.backend.*`) carry values to the runtime's chain and are in no group at all, so no token
   * can ask for one.
   */
  it('serves the secret stores to @admin only, and no group reaches the internal seams', () => {
    for (const operation of ['secrets.backends', 'secrets.set', 'secrets.remove']) {
      assert.include(adminOperations, operation, `@admin serves ${operation}`)
      assert.isTrue(mayCall(['@admin'], operation), `an @admin token reaches ${operation}`)
      for (const groups of [['@default'], ['@default', '@ui'], [toolsExposure], [guestExposure]])
        assert.isFalse(mayCall(groups, operation), `${groups.join(' + ')} must be refused ${operation}`)
    }
    const everyGroup = ['@default', '@ui', '@admin', toolsExposure, guestExposure]
    for (const internal of ['secrets.lookup', 'secrets.backend.get', 'secrets.backend.names', 'secrets.backend.set', 'secrets.backend.remove']) {
      for (const groups of [['@default'], ['@default', '@ui'], ['@admin'], [guestExposure], everyGroup])
        assert.isFalse(mayCall(groups, internal), `${internal} is internal: ${groups.join(' + ')} must be refused it`)
    }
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
