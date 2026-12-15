import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Host } from '../config.ts'
import { parseActiveCounts, placeWithQuota, QuotaEvidence, QuotaEvidenceInvalid, type QuotaPlacementInput } from '../quota-placement.ts'

/**
 * A recorded quota projection is external data the operator writes from `accounts.list`: the same rules as a fleet config
 * apply, so the fixtures here are decoded objects or JSON text, never a process, a shell script or a live socket.
 */

const now = 1_760_000_000_000
const minute = 60_000

const host = (name: string, sessions: number, roles?: ReadonlyArray<string>): Host => {
  const plain: Host = { name, transport: 'local', repo: `/tmp/${name}`, worktrees: `/tmp/${name}-threads`, logs: `/tmp/${name}-logs`, sessions }
  return roles === undefined ? plain : { ...plain, roles }
}

interface Reading {
  readonly host: string
  readonly account: string
  readonly route: string
  readonly checkedAt: number
  readonly remainingPercent: number
  readonly exhausted: boolean
  readonly resetAt: number | null
}

const reading = (over: Partial<Reading>): Reading => ({
  host: 'alpha',
  account: 'acc-a',
  route: 'vibe',
  checkedAt: now,
  remainingPercent: 40,
  exhausted: false,
  resetAt: null,
  ...over,
})

const input = (over: Partial<QuotaPlacementInput> & Pick<QuotaPlacementInput, 'hosts' | 'readings'>): QuotaPlacementInput => ({
  active: [],
  need: 1,
  route: 'vibe',
  now,
  ...over,
})

/** The refusal text both a bad file and a bad placement raise, so a test can assert the hint teaches the next step. */
const refusalOf = (effect: Effect.Effect<unknown, QuotaEvidenceInvalid>) =>
  Effect.gen(function* () {
    const outcome = yield* Effect.match(effect, {
      onSuccess: value => ({ refused: false as const, value }),
      onFailure: error => ({ refused: true as const, error }),
    })

    assert.isTrue(outcome.refused, `this reading set must be refused, got ${JSON.stringify(outcome.refused ? null : outcome.value)}`)
    return outcome.refused ? { message: outcome.error.message, hint: outcome.error.hint } : { message: '', hint: '' }
  })

describe('previewing a host and an account before an order starts', () => {
  it.effect('skips the host with the most room when its account is spent, and places on the host with fresh evidence', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('big', 6), host('small', 2)],
          readings: [
            reading({ host: 'big', account: 'acc-big', exhausted: true, remainingPercent: 0, resetAt: now + 3 * minute }),
            reading({ host: 'small', account: 'acc-small', remainingPercent: 55 }),
          ],
        }),
      )
      assert.deepEqual(result.assignments, [{ host: 'small', account: 'acc-small' }])
      assert.equal(result.unplaced, 0)
      assert.isNull(result.blocked)
      assert.isNull(result.accountReadyAt)
    }),
  )

  it.effect('reports the earliest future account reset and places nothing when every viable host is spent', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('alpha', 4), host('beta', 4)],
          readings: [
            reading({ host: 'alpha', account: 'acc-a', exhausted: true, remainingPercent: 0, resetAt: now + 9 * minute }),
            reading({ host: 'beta', account: 'acc-b', exhausted: true, remainingPercent: 0, resetAt: now + 2 * minute }),
          ],
          need: 2,
        }),
      )
      assert.deepEqual(result.assignments, [])
      assert.equal(result.unplaced, 2)
      assert.equal(result.blocked, 'quota-exhausted')
      assert.equal(result.accountReadyAt, now + 2 * minute)
    }),
  )

  it.effect('never turns a stale row or a missing row into capacity', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('stale', 4), host('silent', 4)],
          readings: [reading({ host: 'stale', account: 'acc-stale', checkedAt: now - 6 * minute, remainingPercent: 80 })],
        }),
      )
      assert.deepEqual(result.assignments, [])
      assert.equal(result.unplaced, 1)
      assert.equal(result.blocked, 'quota-unknown')
      assert.isNull(result.accountReadyAt)
    }),
  )

  it.effect('treats a reading whose reset already elapsed as spent, not as proof of room', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('elapsed', 4), host('fresh', 4)],
          readings: [
            reading({ host: 'elapsed', account: 'acc-elapsed', checkedAt: now - 2 * minute, remainingPercent: 50, resetAt: now - minute }),
            reading({ host: 'fresh', account: 'acc-fresh', remainingPercent: 50 }),
          ],
        }),
      )
      assert.deepEqual(result.assignments, [{ host: 'fresh', account: 'acc-fresh' }])
      assert.equal(result.unplaced, 0)
      assert.isNull(result.accountReadyAt)
    }),
  )

  it.effect('reserves each account once in one placement result', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('alpha', 4)],
          readings: [reading({ host: 'alpha', account: 'acc-a', remainingPercent: 90 })],
          need: 2,
        }),
      )
      assert.deepEqual(result.assignments, [{ host: 'alpha', account: 'acc-a' }])
      assert.equal(result.unplaced, 1)
      assert.equal(result.blocked, 'quota-exhausted')
    }),
  )

  it.effect('prefers the account with the most left when one host holds two', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('alpha', 4)],
          readings: [
            reading({ host: 'alpha', account: 'acc-low', remainingPercent: 12 }),
            reading({ host: 'alpha', account: 'acc-high', remainingPercent: 70 }),
          ],
          need: 2,
        }),
      )
      assert.deepEqual(result.assignments, [
        { host: 'alpha', account: 'acc-high' },
        { host: 'alpha', account: 'acc-low' },
      ])
      assert.equal(result.unplaced, 0)
    }),
  )

  it.effect('still applies the role filter, the host cap and the disk floor', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('mac', 4, ['mac-only']), host('full', 4, ['linux']), host('small', 2, ['linux'])],
          readings: [
            reading({ host: 'mac', account: 'acc-mac', remainingPercent: 90 }),
            reading({ host: 'full', account: 'acc-full', remainingPercent: 90 }),
            reading({ host: 'small', account: 'acc-one', remainingPercent: 90 }),
            reading({ host: 'small', account: 'acc-two', remainingPercent: 60 }),
          ],
          freeDisk: [
            { host: 'mac', bytes: 8 * 1024 ** 3 },
            { host: 'full', bytes: 8 * 1024 ** 3 - 1 },
            { host: 'small', bytes: 8 * 1024 ** 3 },
          ],
          role: 'linux',
          need: 3,
        }),
      )
      assert.deepEqual(result.assignments, [
        { host: 'small', account: 'acc-one' },
        { host: 'small', account: 'acc-two' },
      ])
      assert.equal(result.unplaced, 1)
      assert.equal(result.blocked, 'capacity')
    }),
  )

  it.effect('keeps the active-count reporting the plain placement already does', () =>
    Effect.gen(function* () {
      const result = yield* placeWithQuota(
        input({
          hosts: [host('alpha', 2)],
          active: [
            { host: 'alpha', active: -1 },
            { host: 'ghost', active: 3 },
          ],
          readings: [reading({ host: 'alpha', account: 'acc-a' })],
        }),
      )
      assert.deepEqual(result.invalidCounts, ['alpha'])
      assert.deepEqual(result.unknown, ['ghost'])
      assert.deepEqual(result.assignments, [])
      assert.equal(result.blocked, 'capacity')
    }),
  )
})

describe('a quota file the operator projected wrong', () => {
  it.effect('refuses one account recorded on two hosts', () =>
    Effect.gen(function* () {
      const refusal = yield* refusalOf(
        placeWithQuota(
          input({
            hosts: [host('alpha', 4), host('beta', 4)],
            readings: [reading({ host: 'alpha', account: 'acc-a' }), reading({ host: 'beta', account: 'acc-a' })],
          }),
        ),
      )
      assert.include(refusal.message, 'Account "acc-a" is recorded on both "alpha" and "beta"')
      assert.include(refusal.hint, 'one host')
    }),
  )

  it.effect('refuses two rows for the same host and account', () =>
    Effect.gen(function* () {
      const refusal = yield* refusalOf(
        placeWithQuota(
          input({
            hosts: [host('alpha', 4)],
            readings: [reading({ host: 'alpha', account: 'acc-a', remainingPercent: 10 }), reading({ host: 'alpha', account: 'acc-a', remainingPercent: 90 })],
          }),
        ),
      )
      assert.include(refusal.message, 'Two readings for host "alpha" and account "acc-a"')
      assert.include(refusal.hint, 'one row')
    }),
  )

  it.effect('refuses a reading for a host the config does not have', () =>
    Effect.gen(function* () {
      const refusal = yield* refusalOf(placeWithQuota(input({ hosts: [host('alpha', 4)], readings: [reading({ host: 'ghost', account: 'acc-a' })] })))
      assert.include(refusal.message, 'Reading names host "ghost"')
      assert.include(refusal.hint, 'alpha')
    }),
  )

  it.effect('refuses a reading from another route', () =>
    Effect.gen(function* () {
      const refusal = yield* refusalOf(
        placeWithQuota(input({ hosts: [host('alpha', 4)], readings: [reading({ host: 'alpha', account: 'acc-a', route: 'codex' })] })),
      )
      assert.include(refusal.message, 'route "codex"')
      assert.include(refusal.hint, '--route codex')
    }),
  )

  it.effect('refuses more rows than the finite bounds allow', () =>
    Effect.gen(function* () {
      const perHost = yield* refusalOf(
        placeWithQuota(
          input({
            hosts: [host('alpha', 4)],
            readings: Array.from({ length: 33 }, (_, index) => reading({ host: 'alpha', account: `acc-${index}` })),
          }),
        ),
      )
      assert.include(perHost.message, 'Host "alpha" carries 33 readings; the cap is 32')
      assert.include(perHost.hint, '32')

      const hosts = [host('a', 4), host('b', 4), host('c', 4), host('d', 4), host('e', 4)]
      const many = hosts.flatMap(target =>
        Array.from({ length: target === hosts[4] ? 1 : 32 }, (_, index) => reading({ host: target.name, account: `${target.name}-${index}` })),
      )
      const total = yield* refusalOf(placeWithQuota(input({ hosts, readings: many })))
      assert.include(total.message, '129 readings; the cap is 128')
    }),
  )

  it.effect('refuses percentages and timestamps the schema cannot trust', () =>
    Effect.gen(function* () {
      const over = yield* refusalOf(
        placeWithQuota(input({ hosts: [host('alpha', 4)], readings: [reading({ host: 'alpha', account: 'acc-a', remainingPercent: 140 })] })),
      )
      assert.include(over.message, 'remainingPercent 140')
      assert.include(over.hint, 'between 0 and 100')

      const future = yield* refusalOf(
        placeWithQuota(input({ hosts: [host('alpha', 4)], readings: [reading({ host: 'alpha', account: 'acc-a', checkedAt: -5 })] })),
      )
      assert.include(future.message, 'checkedAt -5')

      const backwards = yield* refusalOf(
        placeWithQuota(
          input({
            hosts: [host('alpha', 4)],
            readings: [reading({ host: 'alpha', account: 'acc-a', resetAt: now - 2 * minute, checkedAt: now - minute })],
          }),
        ),
      )
      assert.include(backwards.message, 'resets at')
    }),
  )
})

describe('the quota file itself', () => {
  it.effect('decodes the readings an operator projects from accounts.list', () =>
    Effect.gen(function* () {
      const evidence = yield* QuotaEvidence.decode(
        JSON.stringify({
          readings: [
            { host: 'alpha', account: 'acc-a', route: 'vibe', checkedAt: now, remainingPercent: 58, exhausted: false, resetAt: null },
            { host: 'beta', account: 'acc-b', route: 'vibe', checkedAt: now, remainingPercent: 0, exhausted: true, resetAt: now + minute },
          ],
        }),
      )
      assert.equal(evidence.readings.length, 2)
      assert.isNull(evidence.readings[0]?.resetAt)
      assert.equal(evidence.readings[1]?.exhausted, true)
    }),
  )

  it.effect('refuses a field the schema does not name, so a typo fails at load', () =>
    Effect.gen(function* () {
      const refusal = yield* refusalOf(
        QuotaEvidence.decode(
          JSON.stringify({
            readings: [{ host: 'alpha', account: 'acc-a', route: 'vibe', checkedAt: now, remainingPercent: 58, exhausted: false, resetAt: null, secret: 'x' }],
          }),
        ),
      )
      assert.include(refusal.message, 'does not match its schema')
      assert.include(refusal.hint, 'remainingPercent')
    }),
  )

  it.effect('refuses a field that is missing rather than defaulting it', () =>
    Effect.gen(function* () {
      const refusal = yield* refusalOf(
        QuotaEvidence.decode(JSON.stringify({ readings: [{ host: 'alpha', account: 'acc-a', route: 'vibe', checkedAt: now, remainingPercent: 58 }] })),
      )
      assert.include(refusal.message, 'does not match its schema')
    }),
  )
})

describe('the CLI reading parser', () => {
  it.effect('accepts host=count pairs', () =>
    Effect.gen(function* () {
      const counts = yield* parseActiveCounts(['alpha=2', 'beta=0'])
      assert.deepEqual(counts, [
        { host: 'alpha', active: 2 },
        { host: 'beta', active: 0 },
      ])
    }),
  )

  it.effect('refuses a malformed count instead of treating it as zero', () =>
    Effect.gen(function* () {
      for (const bad of ['alpha=lots', 'alpha=-1', 'alpha=1.5', 'alpha', 'alpha=2=3', '=2', 'alpha=']) {
        const refusal = yield* refusalOf(parseActiveCounts([bad]))
        assert.include(refusal.message, 'Invalid count')
        assert.include(refusal.hint, 'host=count')
      }
    }),
  )
})
