import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Exit, Ref, type Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { type GuardSpec, type QueryRead, guardsCreate, guardsEval, guardsGet, guardsList, guardsRevise } from '../src/contracts.ts'
import { guardsPlugin } from '../src/index.ts'
import { database, fixture, queueFixture, type Receipt, receiptFixture } from './harness.ts'

type Json = typeof Schema.Json.Type

/**
 * Plan 32 §6.4: a guard reads query operations and decides its clauses with no model. A read it could not finish makes
 * the verdict `unknown`, never `met`; a violation it did see is `unmet`, with the offending items as the residual.
 */
const prs = (items: ReadonlyArray<Json>, next: string | null = null) => ({ items, next })

const noDrafts: GuardSpec = {
  objective: 'no open pull request is a draft',
  reads: [{ as: 'prs', op: 'fixture.prs', complete: { _tag: 'Cursor', path: 'next' } }],
  scope: 'prs.items',
  label: 'title',
  satisfies: 'all',
  clauses: [
    {
      any: [
        { path: 'item.draft', equals: false },
        { path: 'item.state', equals: 'closed' },
      ],
    },
  ],
}

const boot = (items: ReadonlyArray<Json>, next: string | null = null) =>
  Effect.gen(function* () {
    const page = yield* Ref.make(prs(items, next))
    const calls = yield* Ref.make(0)
    const kernel = yield* makeKernel([fixture(page, calls), guardsPlugin()])

    return { kernel, page, calls }
  })

describe('guards', () => {
  it.effect('met, then unmet with the offending items as the residual, from the same stored guard', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000)
      const { kernel, page } = yield* boot([
        { title: 'a', state: 'open', draft: false },
        { title: 'b', state: 'closed', draft: true },
      ])
      const guard = yield* kernel.invoke(guardsCreate, noDrafts)
      assert.strictEqual(guard.revision, 1)
      const met = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.deepStrictEqual(
        { status: met.status, residual: met.residual, unresolved: met.unresolved, evaluatedAt: met.evaluatedAt },
        {
          status: 'met',
          residual: [],
          unresolved: [],
          evaluatedAt: 10_000,
        },
      )
      yield* Ref.set(
        page,
        prs([
          { title: 'a', state: 'open', draft: false },
          { title: 'c', state: 'open', draft: true },
        ]),
      )
      const unmet = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(unmet.status, 'unmet')
      assert.strictEqual(unmet.residual.length, 1)
      assert.match(unmet.residual[0] ?? '', /^c: /)
      assert.notStrictEqual(unmet.evidenceHash, met.evidenceHash, 'other evidence, other hash')
    }).pipe(Effect.provide(database)),
  )

  it.effect('an unfinished read is unknown, never met; a violation it did see is still unmet', () =>
    Effect.gen(function* () {
      const { kernel, page } = yield* boot([{ title: 'a', state: 'open', draft: false }], 'page-2')
      const guard = yield* kernel.invoke(guardsCreate, noDrafts)
      const partial = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(partial.status, 'unknown')
      assert.match(partial.unresolved.join('\n'), /prs: fixture\.prs returned a further page/)
      yield* Ref.set(page, prs([{ title: 'd', state: 'open', draft: true }], 'page-2'))
      assert.strictEqual((yield* kernel.invoke(guardsEval, { id: guard.id })).status, 'unmet')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a missing field or a failed read is unknown', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot([{ title: 'a', state: 'open' }])
      const missing = yield* kernel.invoke(guardsEval, { id: (yield* kernel.invoke(guardsCreate, noDrafts)).id })
      assert.strictEqual(missing.status, 'unknown')
      assert.match(missing.unresolved.join('\n'), /item\.draft is missing/)
      const broken = yield* kernel.invoke(guardsCreate, {
        objective: 'the upstream is green',
        reads: [{ as: 'up', op: 'fixture.broken' }],
        clauses: [{ path: 'up.state', equals: 'green' }],
      })
      const failed = yield* kernel.invoke(guardsEval, { id: broken.id })
      assert.strictEqual(failed.status, 'unknown')
      assert.match(failed.unresolved.join('\n'), /up: fixture\.broken failed/)
    }).pipe(Effect.provide(database)),
  )

  it.effect('reads only query operations, and refuses a guard reading a mutation, an unknown operation or another guard', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot([])
      const refused = (op: string) =>
        kernel.invoke(guardsCreate, { objective: 'x', reads: [{ as: 'r', op }], clauses: [{ path: 'r', exists: true }] }).pipe(Effect.exit)
      for (const op of ['fixture.merge', 'fixture.nope', 'guards.list']) assert.isTrue(Exit.isFailure(yield* refused(op)), op)
      const pattern = yield* kernel
        .invoke(guardsCreate, { objective: 'x', reads: [{ as: 'r', op: 'fixture.prs' }], clauses: [{ path: 'r', matches: '(' }] })
        .pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(pattern), 'a broken pattern is refused at create')
    }).pipe(Effect.provide(database)),
  )

  it.effect('olderThan measures from the evaluation time', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse('2026-12-19T10:00:00Z'))
      const { kernel } = yield* boot([{ title: 'a', openedAt: '2026-12-19T09:00:00Z' }])
      const guard = yield* kernel.invoke(guardsCreate, {
        objective: 'nothing has waited two hours',
        reads: [{ as: 'prs', op: 'fixture.prs', complete: { _tag: 'Cursor', path: 'next' } }],
        scope: 'prs.items',
        satisfies: 'none',
        clauses: [{ path: 'item.openedAt', olderThan: '2 hours' }],
      })
      assert.strictEqual((yield* kernel.invoke(guardsEval, { id: guard.id })).status, 'met')
      yield* TestClock.setTime(Date.parse('2026-12-19T12:00:00Z'))
      assert.strictEqual((yield* kernel.invoke(guardsEval, { id: guard.id })).status, 'unmet')
    }).pipe(Effect.provide(database)),
  )

  it.effect('revise appends an immutable revision; the old one stays readable', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot([])
      const first = yield* kernel.invoke(guardsCreate, noDrafts)
      const second = yield* kernel.invoke(guardsRevise, { id: first.id, expectedRevision: 1, ...noDrafts, objective: 'no drafts at all' })
      assert.strictEqual(second.revision, 2)
      assert.strictEqual((yield* kernel.invoke(guardsGet, { id: first.id })).objective, 'no drafts at all')
      assert.strictEqual((yield* kernel.invoke(guardsGet, { id: first.id, revision: 1 })).objective, noDrafts.objective)
      assert.isTrue(
        Exit.isFailure(yield* kernel.invoke(guardsRevise, { id: first.id, expectedRevision: 1, ...noDrafts }).pipe(Effect.exit)),
        'a stale revision is refused',
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(guardsList, {})).guards.map(guard => [guard.id, guard.revision]),
        [[first.id, 2]],
      )
    }).pipe(Effect.provide(database)),
  )
})

/**
 * Plan 32 §6.10 R1: a clause over a closed enum must sort every value of the enum as fine or violating, so a value the
 * author forgot (C0: `host-failed`) is refused at create, and one the operation gains later makes the verdict `unknown`.
 */
describe('guards enumCoverage', () => {
  const statuses = ['queued', 'landed', 'failed'] as const
  const queueIdle: GuardSpec = {
    objective: 'nothing in the landing queue is failing',
    reads: [{ as: 'queue', op: 'fixture.queue', complete: { _tag: 'Always' } }],
    scope: 'queue.entries',
    label: 'id',
    satisfies: 'none',
    clauses: [{ path: 'item.status', equals: 'failed' }],
  }
  const sorted = { path: 'item.status', fine: ['queued', 'landed'], violating: ['failed'] }
  const bootQueue = (input: { readonly statuses: readonly [string, ...Array<string>]; readonly entries: ReadonlyArray<Json> }) =>
    Effect.gen(function* () {
      const entries = yield* Ref.make(input.entries)

      return yield* makeKernel([queueFixture({ statuses: input.statuses, entries }), guardsPlugin()])
    })
  const refusal = (exit: Exit.Exit<unknown, unknown>) => (Exit.isFailure(exit) ? JSON.stringify(exit.cause) : 'created')

  it.effect('refuses an enum clause with no coverage, an unsorted value, a value in both lists, or a value the enum lacks', () =>
    Effect.gen(function* () {
      const kernel = yield* bootQueue({ statuses: [...statuses], entries: [] })
      const create = (spec: GuardSpec) => kernel.invoke(guardsCreate, spec).pipe(Effect.exit)
      assert.match(refusal(yield* create(queueIdle)), /queue\.entries\[\]\.status is an enum of fixture\.queue/)
      assert.match(refusal(yield* create({ ...queueIdle, enumCoverage: [{ ...sorted, fine: ['queued'] }] })), /does not sort landed/)
      assert.match(
        refusal(yield* create({ ...queueIdle, enumCoverage: [{ ...sorted, fine: ['queued', 'landed', 'failed'] }] })),
        /failed is both fine and violating/,
      )
      assert.match(refusal(yield* create({ ...queueIdle, enumCoverage: [{ ...sorted, fine: ['queued', 'landed', 'merged'] }] })), /merged is not a value/)
      assert.match(
        refusal(yield* create({ ...queueIdle, clauses: [{ path: 'item.status', in: ['failed', 'host_failed'] }], enumCoverage: [sorted] })),
        /host_failed is not a value/,
      )
      assert.strictEqual((yield* kernel.invoke(guardsCreate, { ...queueIdle, enumCoverage: [sorted] })).revision, 1)
    }).pipe(Effect.provide(database)),
  )

  it.effect('a value the operation gains after create makes the verdict unknown, never met', () =>
    Effect.gen(function* () {
      const before = yield* bootQueue({ statuses: [...statuses], entries: [{ id: 'a', status: 'landed' }] })
      const guard = yield* before.invoke(guardsCreate, { ...queueIdle, enumCoverage: [sorted] })
      assert.strictEqual((yield* before.invoke(guardsEval, { id: guard.id })).status, 'met')
      const after = yield* bootQueue({ statuses: [...statuses, 'host-failed'], entries: [{ id: 'a', status: 'host-failed' }] })
      const drifted = yield* after.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(drifted.status, 'unknown')
      assert.match(drifted.unresolved.join('\n'), /does not sort host-failed/)
    }).pipe(Effect.provide(database)),
  )

  it.effect('clauses that accept a value the coverage calls violating are a contradiction: unknown, never met', () =>
    Effect.gen(function* () {
      const kernel = yield* bootQueue({ statuses: [...statuses, 'host-failed'], entries: [{ id: 'a', status: 'host-failed' }] })
      const guard = yield* kernel.invoke(guardsCreate, { ...queueIdle, enumCoverage: [{ ...sorted, violating: ['failed', 'host-failed'] }] })
      const verdict = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(verdict.status, 'unknown')
      assert.match(
        verdict.unresolved.join('\n'),
        /a: the clauses accept it, but queue\.entries\[\]\.status is "host-failed", which enumCoverage sorts as violating/,
      )
    }).pipe(Effect.provide(database)),
  )
})

/**
 * Plan 32 §6.10 R2: a read a scope, `each` or `count` lists must say how it knows it is whole. A read with no
 * declaration is refused; one its own declaration calls partial is `unknown`, never `met`.
 */
describe('guards completeness', () => {
  const counted = (items: ReadonlyArray<Json>, total: number) => ({ items, next: null, total })
  const allOpen = (complete: QueryRead['complete'], each = false): GuardSpec => ({
    objective: 'every pull request is open',
    reads: [{ as: 'prs', op: 'fixture.prs', ...(complete === undefined ? {} : { complete }) }],
    ...(each ? {} : { scope: 'prs.items' }),
    clauses: each ? [{ each: 'prs.items', where: [{ path: 'state', equals: 'open' }] }] : [{ path: 'item.state', equals: 'open' }],
  })

  it.effect('refuses a listed read with no completeness declaration, under a scope, an each or a count', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot([])
      for (const each of [false, true]) {
        const exit = yield* kernel.invoke(guardsCreate, allOpen(undefined, each)).pipe(Effect.exit)
        assert.match(Exit.isFailure(exit) ? JSON.stringify(exit.cause) : 'created', /prs: a guard lists prs\.items, so the read must declare `complete`/)
      }
      const counting = yield* kernel
        .invoke(guardsCreate, { objective: 'two', reads: [{ as: 'prs', op: 'fixture.prs' }], clauses: [{ count: 'prs.items', equals: 2 }] })
        .pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(counting))
      const single = yield* kernel.invoke(guardsCreate, {
        objective: 'x',
        reads: [{ as: 'prs', op: 'fixture.prs' }],
        clauses: [{ path: 'prs.next', exists: false }],
      })
      assert.strictEqual(single.revision, 1, 'a read nothing lists needs no declaration')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a total, a limit or a flag the read does not meet is unknown; met when it does', () =>
    Effect.gen(function* () {
      const { kernel, page } = yield* boot([{ state: 'open' }])
      const verdict = (complete: QueryRead['complete']) =>
        Effect.flatMap(kernel.invoke(guardsCreate, allOpen(complete)), guard => kernel.invoke(guardsEval, { id: guard.id }))
      yield* Ref.set(page, counted([{ state: 'open' }], 3))
      const short = yield* verdict({ _tag: 'Total', items: 'items', total: 'total' })
      assert.strictEqual(short.status, 'unknown')
      assert.match(short.unresolved.join('\n'), /prs: fixture\.prs returned 1 of 3 items/)
      yield* Ref.set(page, counted([{ state: 'open' }, { state: 'open' }], 2))
      assert.strictEqual((yield* verdict({ _tag: 'Total', items: 'items', total: 'total' })).status, 'met')
      const capped = yield* verdict({ _tag: 'Limit', items: 'items', limit: 2 })
      assert.strictEqual(capped.status, 'unknown', 'as many items as the limit may be a cut list')
      assert.match(capped.unresolved.join('\n'), /returned 2 items, the limit/)
      assert.strictEqual((yield* verdict({ _tag: 'Limit', items: 'items', limit: 3 })).status, 'met')
      assert.strictEqual((yield* verdict({ _tag: 'Flag', path: 'next', equals: null })).status, 'met')
      yield* Ref.set(page, { items: [{ state: 'open' }], next: 'p2' })
      assert.strictEqual((yield* verdict({ _tag: 'Flag', path: 'next', equals: null })).status, 'unknown')
      const missing = yield* verdict({ _tag: 'Total', items: 'items', total: 'total' })
      assert.strictEqual(missing.status, 'unknown', 'a declaration naming a missing field cannot prove the read whole')
    }).pipe(Effect.provide(database)),
  )
})

/**
 * Plan 32 §6.10 R3: a `Checks` read decides on the thread's newest check receipt. Met only when it passed on the
 * workspace's current revision within `maxAgeMinutes`; a failed receipt is unmet, a stale or unprovable one unknown.
 */
describe('guards checks read', () => {
  const passed = (startedAt: number) => ({
    done: true,
    freshness: 'current' as const,
    reason: 'passed',
    run: { id: 'r1', startedAt, status: 'passed' as const },
  })
  const checksPass: GuardSpec = {
    objective: 'the checks passed on this revision in the last hour',
    reads: [{ _tag: 'Checks', as: 'checks', threadId: 't1', maxAgeMinutes: 60 }],
    clauses: [{ path: 'checks.run.status', exists: true }],
  }

  it.effect('met on a current passing receipt; unmet when it failed; unknown when stale, unprovable or too old', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse('2026-12-20T10:00:00Z'))
      const receipt = yield* Ref.make<Receipt>(passed(Date.parse('2026-12-20T09:30:00Z')))
      const kernel = yield* makeKernel([receiptFixture(receipt), guardsPlugin()])
      const guard = yield* kernel.invoke(guardsCreate, checksPass)
      const status = () => Effect.map(kernel.invoke(guardsEval, { id: guard.id }), verdict => verdict.status)
      assert.strictEqual(yield* status(), 'met')
      yield* Ref.set(receipt, {
        done: false,
        freshness: 'current',
        reason: 'lint failed',
        run: { id: 'r2', startedAt: Date.parse('2026-12-20T09:50:00Z'), status: 'failed' },
      })
      const failed = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(failed.status, 'unmet')
      assert.match(failed.residual.join('\n'), /lint failed/)
      yield* Ref.set(receipt, { ...passed(Date.parse('2026-12-20T09:30:00Z')), freshness: 'unknown' })
      const unprovable = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(unprovable.status, 'unknown', 'done with no revision to compare is not proof')
      assert.match(unprovable.unresolved.join('\n'), /checks: checks\.done receipt is unknown for the workspace revision/)
      yield* Ref.set(receipt, passed(Date.parse('2026-12-20T08:00:00Z')))
      const old = yield* kernel.invoke(guardsEval, { id: guard.id })
      assert.strictEqual(old.status, 'unknown')
      assert.match(old.unresolved.join('\n'), /older than 60 minutes/)
    }).pipe(Effect.provide(database)),
  )
})
