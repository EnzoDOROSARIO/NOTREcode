import { assert, describe, it } from '@effect/vitest'
import { Exit, Schema } from 'effect'
import { GuestPrefix } from '../src/contracts.ts'
import { resolveWebAuthOptions } from '../src/settings.ts'

describe('web session limits', () => {
  it('caps a configured lifetime at the default maximum', () => {
    assert.strictEqual(resolveWebAuthOptions({ sessionDays: 30, sessionIdleHours: 8 }).sessionDays, 7)
  })

  it('allows a configured lifetime up to a configured maximum', () => {
    assert.strictEqual(resolveWebAuthOptions({ sessionDays: 30, sessionMaxDays: 30, sessionIdleHours: 8 }).sessionDays, 30)
  })

  it('reserves the chat guest prefix', () => {
    const decode = Schema.decodeUnknownExit(GuestPrefix)
    const rejected = decode('guest:chat')
    assert.isTrue(Exit.isFailure(rejected))
    assert.include(String(rejected), 'reserved for chat guests')
    assert.isTrue(Exit.isSuccess(decode('guest:inv_0123')))
  })
})
