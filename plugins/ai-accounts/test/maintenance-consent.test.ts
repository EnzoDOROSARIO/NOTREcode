import { assert, describe, it } from '@effect/vitest'
import type { MaintenanceGrant } from '../src/maintenance-contract.ts'
import { GrantPolicy } from '../src/maintenance-store.ts'

/**
 * The consent policy on its own: a grant is valid only for the recipient it names, on the machine it was issued for,
 * while it is neither revoked nor expired, and only for the CLIs it covers. Every other answer names why, so a refusal
 * can tell the person which step fixes it.
 */

const grant = (fields: Partial<MaintenanceGrant> = {}): MaintenanceGrant => ({
  grantId: 'grant-1',
  machineId: 'machine-target',
  recipient: 'installation:coordinator',
  issuedAt: 1_000,
  expiresAt: 9_000,
  revokedAt: null,
  providers: null,
  note: '',
  ...fields,
})

const verdict = (fields: { readonly grants: ReadonlyArray<MaintenanceGrant>; readonly now?: number; readonly providers?: ReadonlyArray<string> }) =>
  GrantPolicy.verdict({
    grants: fields.grants,
    recipient: 'installation:coordinator',
    machineId: 'machine-target',
    providers: fields.providers,
    now: fields.now ?? 5_000,
  })

describe('maintenance grant policy', () => {
  it('accepts a live grant for this recipient and machine', () => {
    assert.strictEqual(verdict({ grants: [grant()] }), 'valid')
  })

  it('covers only the CLIs it names, and every CLI when it names none', () => {
    assert.strictEqual(verdict({ grants: [grant({ providers: ['claude'] })], providers: ['claude'] }), 'valid')
    assert.strictEqual(verdict({ grants: [grant({ providers: ['claude'] })], providers: ['codex'] }), 'uncovered')
    assert.strictEqual(verdict({ grants: [grant({ providers: null })], providers: ['codex'] }), 'valid')
  })

  it('never revives a revoked grant, even beside a live one', () => {
    assert.strictEqual(verdict({ grants: [grant({ revokedAt: 2_000 })] }), 'revoked')
    // One live row is enough: a second revoked row does not take the permission away.
    assert.strictEqual(verdict({ grants: [grant({ revokedAt: 2_000 }), grant({ grantId: 'grant-2' })] }), 'valid')
  })

  it('expires on its own clock', () => {
    assert.strictEqual(verdict({ grants: [grant()], now: 9_000 }), 'expired')
    assert.strictEqual(verdict({ grants: [grant()], now: 8_999 }), 'valid')
  })

  it('is missing when nothing names this recipient, and foreign when it names another machine', () => {
    assert.strictEqual(verdict({ grants: [] }), 'missing')
    assert.strictEqual(verdict({ grants: [grant({ machineId: 'machine-elsewhere' })] }), 'foreign')
  })

  it('ignores a grant issued to another recipient entirely', () => {
    assert.strictEqual(verdict({ grants: [grant({ recipient: 'installation:someone-else' })] }), 'missing')
  })
})
