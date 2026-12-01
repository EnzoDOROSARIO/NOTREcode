import { assert, describe, it } from '@effect/vitest'
import type { Device } from '@maocode/relay/contracts'
import devicesScreen from '@maocode/relay/tui/devices'

/**
 * The Devices screen's row for a device waiting for its owner to confirm it: the match code is what the person at the
 * terminal compares against the phone, so it leads the row. With an id of sixty characters and two exposure entries the
 * row is wider than the 100 columns a terminal usually gives it, and a code printed last is the field that falls off;
 * a device whose handshake carries no code says so instead of printing a placeholder that reads like a real one. The
 * row's own data still names the whole id, which is what `x` revokes.
 */

const at = 1_700_000_000_000

/** The device waiting for its owner, with an id long enough to fill a 100-column row on its own. */
const pending = (change: Pick<Device, 'id'> & Partial<Device>): Device => ({
  did: `did:key:z6Mk${change.id}`,
  name: 'Pixel 9',
  expose: ['@default', '@project:acme/very-long-scope-name'],
  expiresAt: null,
  approve: false,
  confirmedAt: null,
  sas: 'ABCD-EFGH',
  createdAt: at,
  lastSeenAt: null,
  revokedAt: null,
  ...change,
})

const long = pending({ id: `dev_${'p'.repeat(60)}` })

const row = (device: Device) => {
  const [first] = devicesScreen.rows({ devices: [device] })
  if (first === undefined) throw new Error('the row went missing')
  return first
}

describe('the devices screen', () => {
  it('a pending row leads with its match code', () => {
    const detail = row(long).detail
    assert.isTrue(detail.startsWith('match code ABCD-EFGH · '), `the match code comes first, whatever the id costs: ${detail}`)
  })

  it('a pending row with no code says it is unavailable', () => {
    const detail = row(pending({ id: `dev_${'p'.repeat(60)}`, sas: null })).detail
    assert.isTrue(detail.startsWith('match code unavailable · '), `no placeholder stands in for a code: ${detail}`)
    assert.notInclude(detail, 'XXXX-XXXX')
  })

  it('the row data still holds the full id', () => {
    assert.deepStrictEqual(row(long).data, { id: long.id })
  })
})
