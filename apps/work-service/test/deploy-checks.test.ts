// @vitest-environment node
import { assert, describe, it } from '@effect/vitest'
import { type Answer, domainCheck } from '../src/domain-check.ts'
import { Settings } from '../src/settings.ts'

/** What the deploy decides before it writes anything, on invented answers. */

const read = <A>(value: A): Answer<A> => ({ read: true, value })
const unread = { read: false } as const
const ours = 'invented-worker'
const attachment = { type: 'AAAA', content: '100::' }
const address = { type: 'A', content: '203.0.113.7' }
const check = (records: Parameters<typeof domainCheck>[0]['records'], attachedTo: Parameters<typeof domainCheck>[0]['attachedTo']) =>
  domainCheck({ hostname: 'tasks.example.com', worker: ours, records, attachedTo })

describe('the check of the host name', () => {
  it('goes on with a free name, and with the name this Worker holds already', () => {
    assert.strictEqual(check(read([]), read(undefined))._tag, 'Go')
    assert.strictEqual(check(read([attachment]), read(ours))._tag, 'Go')
    assert.strictEqual(check(unread, read(ours))._tag, 'Go')
    assert.strictEqual(check(unread, unread)._tag, 'Go', 'Cloudflare’s own refusal is the check then')
  })

  it('refuses every other record and names it', () => {
    for (const refused of [
      check(read([address]), read(undefined)),
      check(read([address]), read(ours)),
      check(read([attachment, address]), read(ours)),
      check(read([address]), unread),
    ]) {
      assert.strictEqual(refused._tag, 'Refuse')
      assert.include(refused.said, 'A record of its own (203.0.113.7)')
    }
    assert.strictEqual(check(read([attachment]), read(undefined))._tag, 'Refuse', 'the shape of a record alone does not make it ours')
    assert.strictEqual(check(read([attachment]), unread)._tag, 'Refuse', 'nor does an attachment nobody could read')
  })

  it('refuses a name another Worker holds, also when the records could not be read', () => {
    for (const records of [read([attachment]), read([]), unread]) {
      const refused = check(records, read('another-worker'))
      assert.strictEqual(refused._tag, 'Refuse')
      assert.include(refused.said, 'another-worker')
    }
  })
})

describe('the settings of a deploy', () => {
  it('refuses a setup code under 32 characters and does not repeat it', () => {
    for (const setupCode of ['', 'x'.repeat(31), `${'x'.repeat(31)} \n`]) {
      const said = Settings.problemOf({ setupCode, liveClaims: '5' }) ?? ''
      assert.include(said, 'openssl rand -hex 32')
      assert.isFalse(said.includes('xxx'))
    }
    assert.isUndefined(Settings.problemOf({ setupCode: 'x'.repeat(32), liveClaims: '5' }))
  })

  it('takes a whole number of live claims, five when nothing is set', () => {
    for (const liveClaims of ['0', '-1', '2.5', 'many', '']) assert.include(Settings.problemOf({ setupCode: 'x'.repeat(64), liveClaims }) ?? '', 'LIVE_CLAIMS')
    assert.deepStrictEqual([undefined, 'many', '12'].map(Settings.liveClaimsOf), [5, 5, 12])
  })
})
