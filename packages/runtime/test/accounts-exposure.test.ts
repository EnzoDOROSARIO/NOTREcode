import { assert, describe, it } from '@effect/vitest'
import { adminOperations, exposureOf, guestOperations, uiOperations } from '../src/index.ts'

/**
 * Settings › Accounts reads the stored accounts, asks a CLI for its sign-in state, and lists one enabled account's
 * models in that account's own profile; adding one creates a profile directory on this machine, and signing one in
 * prints the provider's command. The reads are what a full UI client holds; the writes touch the owner's subscriptions
 * and credentials, so they stay with an owner token (@admin).
 */
const reads = ['accounts.list', 'accounts.status', 'accounts.quota', 'accounts.refresh', 'accounts.models'] as const
const writes = ['accounts.add', 'accounts.login'] as const

describe('accounts exposure', () => {
  it('serves harness inventory only through admin exposure and never serves runtime argv', () => {
    assert.include(exposureOf(['@admin']), 'harness.versions')
    for (const exposure of ['@default', '@ui', '@guest', '@tools']) {
      assert.notInclude(exposureOf([exposure]), 'harness.versions')
    }
    assert.notInclude(exposureOf(['@default', '@ui', '@guest', '@admin', '@tools']), 'harness.versionTargets')
  })

  it('keeps replacing a harness CLI on the installation owner, never a default client or a guest', () => {
    const guests = new Set(guestOperations)
    for (const operation of ['harness.updatePlan', 'harness.update']) {
      assert.include(exposureOf(['@admin']), operation)
      for (const exposure of ['@default', '@ui', '@tools']) assert.notInclude(exposureOf([exposure]), operation)
      assert.isFalse(guests.has(operation), `${operation} would let a guest rewrite an executable on this machine`)
    }
  })

  it('serves the one-call update — a notification action — to the installation owner only, like the plan it replaces', () => {
    // A card's Update action runs harness.updateNow under whoever clicked it, so a paired device holding @default would
    // otherwise rewrite an executable with one press and no preview.
    assert.include([...adminOperations], 'harness.updateNow')
    for (const exposure of ['@default', '@ui', '@tools']) assert.notInclude(exposureOf([exposure]), 'harness.updateNow')
    assert.isFalse(new Set(guestOperations).has('harness.updateNow'))
  })

  it('serves the account reads to a UI client, and the writes only to the installation owner', () => {
    assert.includeMembers([...uiOperations], [...reads])
    assert.includeMembers([...adminOperations], [...writes])
    for (const operation of writes) assert.notInclude([...uiOperations], operation)
    for (const operation of reads) assert.notInclude([...adminOperations], operation)
    // Adopting a detected login is a first-run action: it spends an existing subscription like the writes above.
    assert.includeMembers([...adminOperations], ['accounts.adopt'])
  })

  it('is in neither @default nor @guest, so a plain client token and a guest never reach the owner’s accounts', () => {
    const defaults = exposureOf(['@default'])
    const ui = exposureOf(['@ui'])
    const guests = new Set(guestOperations)
    for (const operation of [...reads, ...writes]) {
      assert.notInclude(defaults, operation)
      assert.isFalse(guests.has(operation), `${operation} would hand a guest the owner's accounts`)
    }
    // A server exposing only @ui serves the reads and refuses the writes at admit.
    for (const operation of reads) assert.include(ui, operation)
    for (const operation of writes) assert.notInclude(ui, operation)
  })
})
