import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, Exit, FileSystem, Option, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { adminOperations, clientOperations, exposureOf, guestExposure, guestOperations, uiOperations } from '../../../packages/runtime/src/exposure.ts'
import { WebSessions, webAppPlugin, webGuestLogin, webGuestRevoke, webGuestSessions, webLogin, webRedeem } from '../src/index.ts'

/**
 * A browser guest is `guest:<inviteId>:<n>`: the invite plugin shares the thread with the pattern
 * `guest:<inviteId>:*`, then mints one capped, expiring code here. Every redemption is the next numbered participant,
 * and its session carries the `@guest` ceiling, so the thread rule (members) and the operation family (ceiling) both
 * have to allow the call.
 */

const root: Invocation = { participant: { id: 'root', kind: 'human' }, scope: {}, correlationId: 'corr-root' }
const start = 1_000_000
const localOrigin = 'http://localhost:3000'
const address = '203.0.113.9'

/** The prefix of one invitation's guests, and a longer one that starts with the same characters. */
const inviteA = 'guest:inv_a'
const inviteB = 'guest:inv_ab'

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'web-guests.db')
})

/** The code a browser sends back: it lives in the fragment, next to the thread the invitation names. */
const codeOf = (link: string): string => {
  const marker = '#login='
  const at = link.indexOf(marker)
  return at === -1 ? '' : link.slice(at + marker.length)
}

interface Harness {
  readonly kernel: KernelShape
  readonly sql: SqlClient.SqlClient
  /** The resolver the runtime wires: `@guest` stands for its group. */
  readonly capped: BrowserSessions
  /** A resolver whose host knows no ceiling name, and one that wired none at all: both must refuse a capped session. */
  readonly unknownCeiling: BrowserSessions
  readonly plain: BrowserSessions
}

type BrowserSessions = Effect.Success<ReturnType<typeof WebSessions.fromSql>>

const scenario = (title: string, body: (harness: Harness) => Effect.Effect<void, unknown>) =>
  it.effect(title, () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* TestClock.setTime(start)
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([webAppPlugin()])
        const sql = yield* SqlClient.SqlClient
        const capped = yield* WebSessions.fromSql({
          sql,
          ceilingOf: name => (name === guestExposure ? new Set(exposureOf([guestExposure])) : undefined),
        })
        const unknownCeiling = yield* WebSessions.fromSql({ sql, ceilingOf: () => undefined })
        const plain = yield* WebSessions.fromSql({ sql })
        yield* body({ kernel, sql, capped, unknownCeiling, plain })
      }).pipe(Effect.provide(node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

interface GuestLink {
  readonly prefix: string
  readonly thread: string
  readonly maxUses?: number
  readonly ttlSeconds?: number
}

const guestLink = (kernel: KernelShape, options: GuestLink) =>
  kernel
    .invoke(webGuestLogin, {
      prefix: options.prefix,
      ceiling: '@guest',
      maxUses: options.maxUses ?? 1,
      ttlSeconds: options.ttlSeconds ?? 300,
      thread: options.thread,
      origin: localOrigin,
    })
    .pipe(withInvocation(root))

const redeem = (kernel: KernelShape, code: string) => kernel.invoke(webRedeem, { code, address, userAgent: 'test-browser' })

const guestSessions = (kernel: KernelShape, prefix: string) => kernel.invoke(webGuestSessions, { prefix }).pipe(withInvocation(root))

const revokeGuests = (kernel: KernelShape, prefix: string) => kernel.invoke(webGuestRevoke, { prefix }).pipe(withInvocation(root))

describe('web guest logins', () => {
  scenario('a guest link mints one numbered guest per use, up to its cap', ({ kernel }) =>
    Effect.gen(function* () {
      const minted = yield* guestLink(kernel, { prefix: inviteA, thread: 'th_invited', maxUses: 2 })
      assert.match(minted.link, /^http:\/\/localhost:3000\/\?thread=th_invited#login=[A-Za-z0-9_-]{43}$/u)
      assert.strictEqual(minted.expiresAt, start + 300_000)

      const first = yield* redeem(kernel, codeOf(minted.link))
      const second = yield* redeem(kernel, codeOf(minted.link))
      assert.deepStrictEqual(first.participant, { id: `${inviteA}:1`, kind: 'human' })
      assert.deepStrictEqual(second.participant, { id: `${inviteA}:2`, kind: 'human' })
      assert.notStrictEqual(first.token, second.token)

      const third = yield* Effect.flip(redeem(kernel, codeOf(minted.link)))
      assert.strictEqual(third.message, 'this login link is not valid', 'a spent link answers like an unknown one')
      assert.include(third.hint, 'mao web login')

      const listed = yield* guestSessions(kernel, inviteA)
      assert.deepStrictEqual(
        listed.sessions.map(session => session.participant.id),
        [`${inviteA}:1`, `${inviteA}:2`],
      )
      assert.strictEqual(listed.sessions[0]?.createdAt, start)
      assert.strictEqual(listed.sessions[0]?.lastSeenAt, null, 'a test-hosted resolver has not read it yet')
      assert.strictEqual(listed.sessions[0]?.revokedAt, null)
    }),
  )

  scenario('a guest code expires after ttlSeconds, and the store keeps only its hash', ({ kernel, sql }) =>
    Effect.gen(function* () {
      const minted = yield* guestLink(kernel, { prefix: inviteA, thread: 'th_invited', maxUses: 3, ttlSeconds: 300 })
      const code = codeOf(minted.link)
      const redeemed = yield* redeem(kernel, code)

      const logins = yield* sql<{
        readonly code_hash: string
        readonly participant_prefix: string
        readonly ceiling: string
        readonly max_uses: number
        readonly uses: number
      }>`SELECT code_hash, participant_prefix, ceiling, max_uses, uses FROM web_logins`
      assert.match(logins[0]?.code_hash ?? '', /^[0-9a-f]{64}$/u, 'the code is stored as its SHA-256 only')
      assert.strictEqual(logins[0]?.participant_prefix, inviteA)
      assert.strictEqual(logins[0]?.ceiling, '@guest')
      assert.strictEqual(logins[0]?.max_uses, 3)
      assert.strictEqual(logins[0]?.uses, 1)

      const sessions = yield* sql<{ readonly ceiling: string }>`SELECT ceiling FROM web_sessions`
      assert.strictEqual(sessions[0]?.ceiling, '@guest', 'the session copies the ceiling the invitation named')
      const text = JSON.stringify([logins, sessions])
      assert.notInclude(text, code)
      assert.notInclude(text, redeemed.token)

      yield* TestClock.adjust('301 seconds')
      const expired = yield* Effect.flip(redeem(kernel, code))
      assert.strictEqual(expired.message, 'this login link is not valid')
    }),
  )

  scenario("a guest revoke ends exactly its own invitation's sessions and unused codes", ({ kernel }) =>
    Effect.gen(function* () {
      const a = yield* guestLink(kernel, { prefix: inviteA, thread: 'th_invited', maxUses: 2 })
      const b = yield* guestLink(kernel, { prefix: inviteB, thread: 'th_other', maxUses: 2 })
      const codeA = codeOf(a.link)
      const codeB = codeOf(b.link)
      const sessionB = yield* redeem(kernel, codeB)
      const sessionA = yield* redeem(kernel, codeA)

      const revoked = yield* revokeGuests(kernel, inviteA)
      assert.deepStrictEqual(revoked, { logins: 1, sessions: 1 }, 'the unused code and the one session are both ended')

      const conversations = yield* guestSessions(kernel, inviteA)
      assert.strictEqual(conversations.sessions[0]?.revokedAt, start)
      const others = yield* guestSessions(kernel, inviteB)
      assert.strictEqual(others.sessions[0]?.revokedAt, null, 'the longer prefix is another invitation')
      assert.deepStrictEqual(others.sessions[0]?.participant, { id: `${inviteB}:1`, kind: 'human' })

      const replay = yield* Effect.flip(redeem(kernel, codeA))
      assert.strictEqual(replay.message, 'this login link is not valid', 'the revoked link is spent')
      assert.strictEqual((yield* redeem(kernel, codeB)).participant.id, `${inviteB}:2`, 'the other invitation still signs in')

      const unknown = yield* revokeGuests(kernel, 'guest:inv_missing')
      assert.deepStrictEqual(unknown, { logins: 0, sessions: 0 }, 'revoking nothing is a no-op, not an error')
      assert.notStrictEqual(sessionA.token, sessionB.token)
    }),
  )

  scenario('web.guestSessions never returns a token, a code or an address', ({ kernel }) =>
    Effect.gen(function* () {
      const minted = yield* guestLink(kernel, { prefix: inviteA, thread: 'th_invited' })
      const redeemed = yield* redeem(kernel, codeOf(minted.link))
      const listed = yield* guestSessions(kernel, inviteA)
      const text = JSON.stringify(listed)
      assert.notInclude(text, redeemed.token)
      assert.notInclude(text, codeOf(minted.link))
      assert.notInclude(text, address)
      assert.notInclude(text, 'test-browser')
      assert.deepStrictEqual(Object.keys(listed.sessions[0] ?? {}).sort(), ['createdAt', 'lastSeenAt', 'participant', 'revokedAt'])
    }),
  )

  scenario('a guest login refuses anything but a guest participant prefix and the @guest ceiling', ({ kernel }) =>
    Effect.gen(function* () {
      for (const prefix of ['alice', 'guest:', 'guest:INV_A', 'guest:inv a', `guest:${'x'.repeat(80)}`]) {
        // The wire boundary decodes the input, so a bad prefix is refused before the plugin runs.
        const exit = yield* Effect.exit(
          kernel.invokeEncoded('web.guestLogin', { prefix, ceiling: '@guest', maxUses: 1, ttlSeconds: 300, thread: 'th_invited', origin: localOrigin }),
        )
        assert.isTrue(Exit.isFailure(exit), `${prefix} is not a guest participant prefix`)
      }
      const wider = yield* Effect.flip(
        kernel.invokeEncoded('web.guestLogin', { prefix: inviteA, ceiling: '@admin', maxUses: 1, ttlSeconds: 300, thread: 'th_invited', origin: localOrigin }),
      )
      assert.strictEqual(wider._tag, 'InvalidInput', 'a session may carry the @guest ceiling, never a wider group')
    }),
  )

  scenario('a guest session resolves with its ceiling, and a host that cannot resolve the name refuses it', ({ kernel, capped, unknownCeiling, plain }) =>
    Effect.gen(function* () {
      const minted = yield* guestLink(kernel, { prefix: inviteA, thread: 'th_invited', maxUses: 2 })
      const redeemed = yield* redeem(kernel, codeOf(minted.link))

      const authenticated = Option.getOrThrow(yield* capped(redeemed.token))
      assert.deepStrictEqual(authenticated.participant, { id: `${inviteA}:1`, kind: 'human' })
      assert.deepStrictEqual(authenticated.ceiling, new Set(exposureOf([guestExposure])))
      assert.include([...(authenticated.ceiling ?? [])], 'threads.get', 'the ceiling is the @guest family')
      assert.notInclude([...(authenticated.ceiling ?? [])], 'threads.create')

      // A host that wired no ceiling resolver, or one that does not know the name, admits nothing: fail closed.
      assert.isTrue(Option.isNone(yield* plain(redeemed.token)))
      assert.isTrue(Option.isNone(yield* unknownCeiling(redeemed.token)))

      // An ordinary browser session carries no ceiling and resolves under every resolver.
      const ordinary = yield* kernel.invoke(webLogin, { origin: localOrigin }).pipe(withInvocation(root))
      const ordinarySession = yield* redeem(kernel, codeOf(ordinary.link))
      assert.isUndefined(Option.getOrThrow(yield* plain(ordinarySession.token)).ceiling)

      // Revoked: the resolver refuses the token, and the live connection's recheck fails.
      yield* revokeGuests(kernel, inviteA)
      assert.isTrue(Option.isNone(yield* capped(redeemed.token)))
      const refused = yield* Effect.flip(authenticated.recheck ?? Effect.void)
      assert.strictEqual(refused._tag, 'Unauthenticated')
    }),
  )

  scenario('web.guestSessions sees a session after its first call, and a revoke keeps the list for the audit', ({ kernel, capped }) =>
    Effect.gen(function* () {
      const minted = yield* guestLink(kernel, { prefix: inviteA, thread: 'th_invited' })
      const redeemed = yield* redeem(kernel, codeOf(minted.link))
      yield* capped(redeemed.token)
      const listed = yield* guestSessions(kernel, inviteA)
      assert.strictEqual(listed.sessions[0]?.lastSeenAt, start, 'the resolver records the first use')

      yield* revokeGuests(kernel, inviteA)
      const after = yield* guestSessions(kernel, inviteA)
      assert.lengthOf(after.sessions, 1, 'a revoked session stays visible to the owner')
      assert.strictEqual(after.sessions[0]?.revokedAt, start)
    }),
  )
})

describe('guest login exposure', () => {
  const guestLoginOperations = ['web.guestLogin', 'web.guestRevoke', 'web.guestSessions'] as const

  it('keeps the three guest operations in no group: the invites plugin calls them in-process', () => {
    for (const operations of [clientOperations, uiOperations, adminOperations, guestOperations])
      for (const operation of guestLoginOperations)
        assert.notInclude([...operations], operation, `${operation} is Internal: the invite plugin calls it, no client does`)
    const served = exposureOf(['@default', '@ui', '@admin', '@guest', '@tools'])
    for (const operation of guestLoginOperations) assert.notInclude(served, operation)
    assert.notInclude([...exposureOf([guestExposure])], 'web.guestLogin', 'a guest can never mint an invitation')
    assert.notInclude([...exposureOf([guestExposure])], 'web.guestRevoke', 'a guest can never revoke one either')
  })
})
