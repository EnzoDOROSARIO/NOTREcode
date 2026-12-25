import { assert, describe, it } from '@effect/vitest'
import type { Account, AuthStatus } from '../src/contracts.ts'
import { SignInEndDate } from '../src/sign-in-end-date.ts'

const day = 86_400_000
const now = Date.UTC(2026, 11, 25, 21)
const never = Number.POSITIVE_INFINITY

const account: Account = {
  id: 'cc-1',
  kind: 'claude',
  displayName: 'Claude Home',
  host: 'local',
  profileDir: '/profiles/cc-1',
  secret: null,
  provider: null,
  enabled: true,
  priority: 0,
  labels: [],
  allowExtraUsage: false,
  createdAt: 0,
}
const signedIn: AuthStatus = { account: 'cc-1', state: 'authenticated', method: 'claude.ai', detail: 'signed in', checkedAt: now }

const askAt = (options: { readonly account?: Partial<Account>; readonly auth?: Partial<AuthStatus>; readonly triedAt?: number; readonly names?: false }) =>
  SignInEndDate.askAt({
    account: { ...account, ...options.account },
    driver: options.names === false ? {} : { namesSignInEnd: true },
    auth: { ...signedIn, ...options.auth },
    now,
    triedAt: options.triedAt,
    localHost: 'local',
  })

describe('when a CLI is asked for the date its sign-in ends', () => {
  it('at once when never asked, a day later when it named none or did not answer, never while a date is known', () => {
    assert.strictEqual(askAt({}), 0)
    assert.strictEqual(askAt({ auth: { signInEndsAt: null, signInEndAskedAt: now - 1 } }), now - 1 + day)
    assert.strictEqual(askAt({ triedAt: now - 5 }), now - 5 + day)
    assert.strictEqual(askAt({ auth: { signInEndsAt: now + 1, signInEndAskedAt: now - 9 * day } }), never)
  })

  it('again once the date passed while the sign-in still works: that is a new sign-in', () => {
    const passed = { signInEndsAt: now - 1, signInEndAskedAt: now - 20 * day }
    assert.isAtMost(askAt({ auth: passed }), now)
    assert.deepStrictEqual(SignInEndDate.kept({ ...signedIn, ...passed }, now), { signInEndAskedAt: now - 20 * day })
  })

  it('never for an account that is off, elsewhere, signed out, on a key, or whose CLI names no dates', () => {
    assert.strictEqual(askAt({ account: { enabled: false } }), never)
    assert.strictEqual(askAt({ account: { host: 'studio' } }), never)
    assert.strictEqual(askAt({ account: { secret: 'secret:KEY' } }), never)
    assert.strictEqual(askAt({ auth: { state: 'unauthenticated' } }), never)
    assert.strictEqual(askAt({ names: false }), never)
  })
})
