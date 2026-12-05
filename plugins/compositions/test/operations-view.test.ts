import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'

/**
 * The Operations frame's reading of `operations.list` (owner round 28, item 16: "a raw list of 900 ids"), replicating
 * an API reference (Swagger UI, Stripe's API docs): operations grouped by namespace with a count, a kind filter, an
 * Extended / Unresolved filter and a search over the id and the description. The frame draws what `group` answers; this
 * is the part that decides it, run here on the same file the frame loads.
 */

type Row = Parameters<typeof globalThis.operationsView.counts>[0][number]

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  kind: 'query',
  description: `${id} does a thing`,
  implementedBy: 'core',
  contributions: 1,
  direct: true,
  unresolved: null,
  ...over,
})

const rows = [
  row('threads.list'),
  row('threads.create', { kind: 'mutation', contributions: 4, direct: false }),
  row('accounts.add', { kind: 'mutation', description: 'Add an AI account' }),
  row('runs.watch', { kind: 'stream' }),
  row('ghost.op', { implementedBy: null, unresolved: 'no implementation' }),
]

const view = Effect.promise(async () => {
  // The frame loads it as a classic script, which publishes its functions on the global object.
  await import('../ui/operations-view.js')
  return globalThis.operationsView
})

describe('Operations frame view', () => {
  it.effect('operations group by namespace, alphabetically, each row named without its namespace', () =>
    Effect.gen(function* () {
      const { group } = yield* view
      const grouped = group(rows, { query: '', kind: '', only: '' })
      assert.deepStrictEqual(
        grouped.map(each => [each.namespace, each.rows.map(one => one.name)]),
        [
          ['accounts', ['add']],
          ['ghost', ['op']],
          ['runs', ['watch']],
          ['threads', ['create', 'list']],
        ],
      )
    }),
  )

  it.effect('the kind, Extended and Unresolved filters and the search narrow the groups; empty groups disappear', () =>
    Effect.gen(function* () {
      const { group, counts } = yield* view
      assert.deepStrictEqual(
        group(rows, { query: '', kind: 'mutation', only: '' }).map(each => each.namespace),
        ['accounts', 'threads'],
      )
      assert.deepStrictEqual(
        group(rows, { query: '', kind: '', only: 'extended' }).flatMap(each => each.rows.map(one => one.id)),
        ['threads.create'],
      )
      assert.deepStrictEqual(
        group(rows, { query: '', kind: '', only: 'unresolved' }).flatMap(each => each.rows.map(one => one.id)),
        ['ghost.op'],
      )
      assert.deepStrictEqual(
        group(rows, { query: 'AI ACCOUNT', kind: '', only: '' }).flatMap(each => each.rows.map(one => one.id)),
        ['accounts.add'],
        'the search reads the description too, case-insensitively',
      )
      assert.deepStrictEqual(counts(rows), { all: 5, query: 2, mutation: 2, stream: 1, subscription: 0, extended: 1, unresolved: 1 })
    }),
  )
})
