import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { committedProblems } from '../main.ts'
import { ageInDays, maxAgeDays, maxQuarantineDays, problems, type QuarantineProblem } from '../rules.ts'
import type { QuarantineEntry } from '../entries.ts'

const now = new Date('2026-11-28T12:00:00.000Z')

const entry = (change: Partial<QuarantineEntry> = {}): QuarantineEntry => ({
  file: 'apps/example/test/flaky.test.ts',
  name: 'the one that flakes',
  owner: 'lead',
  since: '2026-11-28',
  reason: 'a loaded runner reaches the budget before the child answers',
  issue: 'plans/17-verification-debt.md Q1',
  ...change,
})

const named = (found: ReadonlyArray<QuarantineProblem>) => found.map(problem => problem.entry)

describe('quarantine entries', () => {
  it('counts whole days from the day the quarantine started', () => {
    assert.strictEqual(ageInDays({ since: '2026-11-28', now }), 0)
    assert.strictEqual(ageInDays({ since: '2026-11-21', now }), 7)
    assert.isUndefined(ageInDays({ since: '2026-11-31', now }), 'a day that does not exist is not a date')
    assert.isUndefined(ageInDays({ since: '28/11/2026', now }))
  })

  it('accepts an owned, dated and tracked entry', () => {
    assert.deepStrictEqual(problems({ entries: [entry()], now }), [])
  })

  it('rejects an entry with no owner', () => {
    assert.deepStrictEqual(named(problems({ entries: [entry({ owner: ' ' })], now })), ['apps/example/test/flaky.test.ts > the one that flakes'])
  })

  it('rejects an entry past the budget, naming its age and the way out', () => {
    const found = problems({ entries: [entry({ since: '2026-11-14' })], now })
    assert.strictEqual(found.length, 1)
    assert.match(found[0]?.problem ?? '', new RegExp(`14 days ago, past the ${maxAgeDays}-day budget`, 'u'))
  })

  it('rejects an entry that links no row, names no reason, or is dated in the future', () => {
    assert.strictEqual(problems({ entries: [entry({ issue: '' })], now }).length, 1)
    assert.strictEqual(problems({ entries: [entry({ reason: '' })], now }).length, 1)
    assert.strictEqual(problems({ entries: [entry({ since: '2026-12-01' })], now }).length, 1)
  })

  it('rejects a duplicate entry and a subject that is not a test file', () => {
    assert.deepStrictEqual(named(problems({ entries: [entry(), entry()], now })), ['apps/example/test/flaky.test.ts > the one that flakes'])
    assert.strictEqual(problems({ entries: [entry({ file: 'apps/example/src/flaky.ts' })], now }).length, 1)
  })

  it('accepts an entry that carries the fields a waiver reads', () => {
    const found = problems({
      entries: [entry({ signature: '4f2a9c1b', platform: 'darwin', ceiling: 0.05, expires: '2026-12-05' })],
      now,
    })
    assert.deepStrictEqual(found, [])
  })

  it('rejects an expiry past the seven-day quarantine', () => {
    const found = problems({ entries: [entry({ expires: '2026-12-10' })], now })
    assert.match(found.map(problem => problem.problem).join(' '), new RegExp(`past the ${maxQuarantineDays}-day quarantine`, 'u'))
  })

  it('rejects an expired entry, an expiry before its start and an unusable expiry', () => {
    const expired = problems({ entries: [entry({ since: '2026-11-20', expires: '2026-11-25' })], now })
    assert.match(expired.map(problem => problem.problem).join(' '), /expired 3 days ago/u)
    const backwards = problems({ entries: [entry({ expires: '2026-11-27' })], now })
    assert.match(backwards.map(problem => problem.problem).join(' '), /expires before it starts/u)
    const unusable = problems({ entries: [entry({ expires: '2026-02-31' })], now })
    assert.match(unusable.map(problem => problem.problem).join(' '), /unusable expiry/u)
  })

  it('rejects a platform, a ceiling or a signature a waiver could not read', () => {
    const platform = problems({ entries: [entry({ platform: 'win32' })], now })
    assert.match(platform.map(problem => problem.problem).join(' '), /names platform/u)
    const ceiling = problems({ entries: [entry({ ceiling: 0.5 })], now })
    assert.match(ceiling.map(problem => problem.problem).join(' '), /ceiling of 0.5/u)
    const empty = problems({ entries: [entry({ signature: ' ' })], now })
    assert.match(empty.map(problem => problem.problem).join(' '), /empty signature/u)
  })

  // The committed list is what CI acts on: this is the gate that forces a fix, or a removal, within the budget.
  it.live('the committed list is owned, dated, tracked and names files that exist', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      assert.deepStrictEqual(yield* committedProblems(root), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
