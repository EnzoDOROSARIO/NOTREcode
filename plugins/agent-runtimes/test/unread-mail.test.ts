import { assert, describe, it } from '@effect/vitest'
import { UnreadMail, unreadMailMaxAgeDefaultMs, unreadMailSkipsDefault } from '../src/unread-mail.ts'

const hour = 60 * 60 * 1000
const now = 1_000 * hour
const mail = (hoursAgo: number) => ({ author: { id: 'mail:thread-sender', kind: 'automation' as const, installation: null }, at: now - hoursAgo * hour })
const isOld = (unread: ReadonlyArray<ReturnType<typeof mail>>, turnEndedHoursAgo: number) =>
  UnreadMail.isOld(unread, { turnEndedAt: now - turnEndedHoursAgo * hour, now, maxAgeMs: unreadMailMaxAgeDefaultMs })

describe('UnreadMail', () => {
  it('is old when both the mail and the last turn are', () => assert.isTrue(isOld([mail(120), mail(119)], 119)))
  it('is fresh when one mail came in lately, on a thread that ended long ago', () => assert.isFalse(isOld([mail(120), mail(1)], 119)))
  it('is fresh when it waited for a long turn the restart cut off', () => assert.isFalse(isOld([mail(30)], 0)))
  it('still counts after a wait for a five-hour plan window', () => assert.isFalse(isOld([mail(5)], 5)))
  it('never starts Vibe by itself by default, by model or by runtime id', () => {
    assert.isTrue(UnreadMail.startsByName('vibe/some-model', unreadMailSkipsDefault))
    assert.isTrue(UnreadMail.startsByName('vibe', unreadMailSkipsDefault))
    assert.isFalse(UnreadMail.startsByName('claude-code', unreadMailSkipsDefault))
  })
})
