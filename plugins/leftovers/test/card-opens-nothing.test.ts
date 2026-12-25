import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { uiContextCards } from '@notrecode/runtime-contracts/context-cards'
import { uiThreadBands } from '@notrecode/runtime-contracts/thread-bands'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { Effect, FileSystem, Path } from 'effect'
import { leftoversDeclare, leftoversKnown, leftoversList, leftoversOwnerGone, leftoversPreview, leftoversRemove, leftoversScan } from '../src/contracts.ts'
import { leftoversPlugin } from '../src/index.ts'
import { makeKnownLooks } from '../src/known.ts'

/**
 * What opening a thread costs. On 2026-12-25 the Clean-up card searched for leftovers on every thread opened: 144
 * `leftovers.list` calls in 24 openings, 4.9 s each. The card now shows the last look and only the review looks.
 */

const thread = 'thread-archived'

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-card-opens-' })
  const count = { lists: 0, scans: 0 }
  const counting = definePlugin({
    id: 'counting',
    version: '0.0.0',
    operations: [],
    setup: Effect.succeed([
      contribute(leftoversOwnerGone).impl({
        name: 'threads',
        match: { keys: ['thread'] },
        run: () => Effect.succeed({ state: 'gone' as const, reason: 'archived', since: 0 }),
      }),
      contribute(leftoversList).around({ name: 'count-lists', wrap: next => input => Effect.suspend(() => (count.lists++, next(input))) }),
      contribute(leftoversScan).around({ name: 'count-scans', wrap: next => input => Effect.suspend(() => (count.scans++, next(input))) }),
    ]),
  })
  const kernel = yield* makeKernel([uiHostPlugin(), leftoversPlugin({ home: path.join(dir, 'home'), kinds: ['owned'] }), counting])
  const tmp = path.join(dir, '.tmp', 'x')
  const marker = path.join(tmp, '.owner')
  yield* fs.makeDirectory(tmp, { recursive: true })
  const row = yield* kernel
    .invoke(leftoversDeclare, { kind: 'tmp', key: tmp, title: 'scratch folder', detail: 'scratch files', path: tmp, marker })
    .pipe(withInvocation({ participant: { id: 'agent:builder', kind: 'agent' }, scope: { thread }, correlationId: 'card-opens' }))
  yield* fs.writeFileString(marker, `${row.id}\n`)
  /** What the thread page reads when it opens and on each later round. */
  const open = Effect.map(
    Effect.all([kernel.invoke(uiContextCards, { threadId: thread }), kernel.invoke(uiThreadBands, { threadId: thread })], { concurrency: 'unbounded' }),
    ([cards]) => cards.find(card => card.id === 'leftovers.cleanup'),
  )

  return { kernel, count, open, row }
})

describe('opening a thread', () => {
  it.effect('looks for no leftovers, however often its cards are read, and says nobody has looked yet', () =>
    Effect.gen(function* () {
      const { count, open } = yield* fixture
      const card = yield* open
      yield* Effect.forEach([1, 2, 3, 4, 5], () => open)
      assert.deepStrictEqual(count, { lists: 0, scans: 0 })
      assert.strictEqual(card?.summary, 'Not looked up yet')
      assert.deepStrictEqual(
        card?.actions.map(action => action.title),
        ['Preview clean-up'],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('looks once when the review opens, and the card shows that look afterwards', () =>
    Effect.gen(function* () {
      const { kernel, count, open } = yield* fixture
      yield* open
      yield* kernel.invoke(leftoversList, { thread })
      const card = yield* open
      assert.deepStrictEqual(count, { lists: 1, scans: 1 })
      assert.deepStrictEqual(
        card?.rows.map(row => [row.value, row.label]),
        [['Delete', 'scratch folder']],
      )
      assert.isDefined(card?.facts.find(fact => fact.label === 'Looked up'))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a removal looks again itself, and what the card knew before it is forgotten', () =>
    Effect.gen(function* () {
      const { kernel, count, row } = yield* fixture
      yield* kernel.invoke(leftoversList, { thread })
      const human = withInvocation({ participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'card-opens' })
      const receipt = yield* kernel.invoke(leftoversPreview, { action: 'remove', ids: [row.id], thread }).pipe(human)
      const before = count.scans
      const removed = yield* kernel.invoke(leftoversRemove, { ids: [row.id], confirm: true, thread, expectedToken: receipt.token }).pipe(human)
      assert.deepStrictEqual(
        removed.outcomes.map(outcome => [outcome.removed, outcome.message]),
        [[true, 'Deleted.']],
      )
      assert.isAbove(count.scans, before, 'the removal never acts on the stored look')
      assert.isFalse((yield* kernel.invoke(leftoversKnown, { thread })).known)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('keeps no look that began before a removal, and never an older one over a newer', () => {
    const plan = { kept: 0, cleanup: 0, ready: false, title: null, summary: '', head: '', by: null, note: '', unread: null }
    const looks = makeKnownLooks()
    const early = looks.begin()
    looks.forget()
    early(thread, { at: 1, items: [], plan })
    assert.isUndefined(looks.of(thread))
    const [first, second] = [looks.begin(), looks.begin()]
    second(thread, { at: 3, items: [], plan })
    first(thread, { at: 2, items: [], plan })
    assert.strictEqual(looks.of(thread)?.at, 3)
  })
})
