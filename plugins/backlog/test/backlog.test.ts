import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type Participant } from '@maocode/kernel'
import { toolsList } from '@maocode/mcp/contracts'
import { reviewsAccept, reviewsList, reviewsReject } from '@maocode/reviews/contracts'
import { runsGet } from '@maocode/runs'
import { messagesList, messagesSend, threadsCreate, threadsList } from '@maocode/threads/contracts'
import { Effect, type Scope } from 'effect'
import {
  backlogClaim,
  backlogCreate,
  backlogGet,
  backlogList,
  backlogMove,
  backlogReconcile,
  backlogRelease,
  backlogRemove,
  backlogStart,
  backlogUpdate,
} from '../src/contracts.ts'
import { ItemRefs } from '../src/refs.ts'
import { as, scratch, session, untilItem } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

const alice: Participant = { id: 'agent:alice', kind: 'agent' }
const bob: Participant = { id: 'agent:bob', kind: 'agent' }

describe('b: references', () => {
  it('parses item ids and rejects look-alikes', () => {
    assert.deepStrictEqual(ItemRefs.inText('see b:k3f9, b:K3F9 and (b:a2b4c).'), ['k3f9', 'a2b4c'])
    assert.deepStrictEqual(
      ItemRefs.inText('rb:k3f9 /b:k3f9 b:k3f9xy b:1234 b:todo b:k3f'),
      [],
      'prefixes, suffixes, all-digit and non-Crockford words are not refs',
    )
    assert.strictEqual(ItemRefs.parse('b:k3f9'), 'k3f9')
    assert.strictEqual(ItemRefs.parse('9999'), undefined)
  })

  it('mints ids with a letter that no item holds', () => {
    // `0000` has no letter and `a000` is taken: the third draw wins.
    const draws = [0, 0, 0, 0, 10, 0, 0, 0, 11, 0, 0, 0]
    let index = 0
    const id = ItemRefs.mint({ taken: new Set(['a000']), pick: bound => (draws[index++] ?? 1) % bound })
    assert.strictEqual(id, 'b000')
  })
})

describe('items', () => {
  live('create, update, move and the done governance; removal needs confirm', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'Blocker', status: 'todo' })
          const item = yield* kernel.invoke(backlogCreate, { title: 'Ship it', body: `needs b:${blocker.id}`, priority: 'high', tags: ['web'] })
          assert.strictEqual(item.status, 'inbox')
          assert.deepStrictEqual(
            item.links.map(link => [link.type, link.target, link.relation]),
            [['item', blocker.id, 'related']],
            'a b: ref in the body links the item',
          )
          const dependent = yield* kernel.invoke(backlogUpdate, {
            id: `b:${item.id}`,
            addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }],
            removeLinks: [{ type: 'item', target: blocker.id }],
            expectedRevision: item.revision,
          })
          assert.deepStrictEqual(
            dependent.links.map(link => link.relation),
            ['depends-on'],
          )
          const stale = yield* Effect.flip(kernel.invoke(backlogUpdate, { id: item.id, title: 'x', expectedRevision: item.revision }))
          assert.strictEqual(stale._tag, 'RevisionConflict')

          const ready = (yield* kernel.invoke(backlogList, { ready: true })).items.map(each => each.id)
          assert.include(ready, blocker.id)
          assert.notInclude(ready, item.id, 'an item whose depends-on is open is not ready')

          const refused = yield* Effect.flip(kernel.invoke(backlogMove, { id: blocker.id, status: 'done' }).pipe(as(alice)))
          assert.strictEqual(refused._tag, 'TransitionRefused', 'an agent cannot mark work done without an accepted review')
          yield* kernel.invoke(backlogMove, { id: blocker.id, status: 'done' })
          assert.include(
            (yield* kernel.invoke(backlogList, { ready: true })).items.map(each => each.id),
            item.id,
          )

          const badColumn = yield* Effect.flip(kernel.invoke(backlogMove, { id: item.id, status: 'nowhere' }))
          assert.strictEqual(badColumn._tag, 'ItemInvalid')
          const unconfirmed = yield* Effect.flip(kernel.invoke(backlogRemove, { id: item.id, confirm: false }))
          assert.strictEqual(unconfirmed._tag, 'ItemInvalid')
          yield* kernel.invoke(backlogRemove, { id: item.id, confirm: true })
          const gone = yield* Effect.flip(kernel.invoke(backlogGet, { id: item.id }))
          assert.strictEqual(gone._tag, 'ItemNotFound')

          const tools = (yield* kernel.invoke(toolsList, {})).tools.map(tool => tool.operation)
          assert.includeMembers(tools, ['backlog.list', 'backlog.start', 'backlog.claim', 'backlog.sync', 'backlog.remove'])
          assert.notInclude(tools, 'backlog.tracker.fetch', 'the tracker seam stays internal')
        }),
      )
    }),
  )
})

describe('claims', () => {
  live('two agents never hold the same item; only the holder or a person releases; a claimed item cannot be started by another agent', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Contended', status: 'todo' })
          const claimed = yield* kernel.invoke(backlogClaim, { id: item.id }).pipe(as(alice))
          assert.strictEqual(claimed.claim?.holder.id, alice.id)

          const conflict = yield* Effect.flip(kernel.invoke(backlogClaim, { id: item.id }).pipe(as(bob)))
          assert.strictEqual(conflict._tag, 'ClaimConflict')
          if (conflict._tag === 'ClaimConflict') assert.include(conflict.hint, 'do not retry')

          const renewed = yield* kernel.invoke(backlogClaim, { id: item.id, leaseMinutes: 5 }).pipe(as(alice))
          assert.isAbove(renewed.revision, claimed.revision, 'the holder renews its own lease')

          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length
          const startConflict = yield* Effect.flip(kernel.invoke(backlogStart, { id: item.id }).pipe(as(bob)))
          assert.strictEqual(startConflict._tag, 'ClaimConflict')
          assert.lengthOf((yield* kernel.invoke(threadsList, {})).threads, threadsBefore, 'a refused start creates no thread')

          const notHolder = yield* Effect.flip(kernel.invoke(backlogRelease, { id: item.id }).pipe(as(bob)))
          assert.strictEqual(notHolder._tag, 'ClaimConflict')
          const released = yield* kernel.invoke(backlogRelease, { id: item.id })
          assert.isNull(released.claim, 'a person can release anyone’s claim')
          assert.strictEqual((yield* kernel.invoke(backlogClaim, { id: item.id }).pipe(as(bob))).claim?.holder.id, bob.id)
        }),
      )
    }),
  )

  live('of two concurrent claims exactly one wins', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Race', status: 'todo' })
          const outcomes = yield* Effect.all(
            [alice, bob].map(agent => Effect.result(kernel.invoke(backlogClaim, { id: item.id }).pipe(as(agent)))),
            { concurrency: 'unbounded' },
          )
          assert.deepStrictEqual(outcomes.map(outcome => outcome._tag).toSorted(), ['Failure', 'Success'])
        }),
      )
    }),
  )
})

describe('lifecycle', () => {
  live('start → review → accept → done, with links, a receipt and the claim released', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['fixed the login form'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Fix login', body: 'The form drops the password.', status: 'todo' })
          const started = yield* kernel.invoke(backlogStart, { id: item.id, wait: true })
          assert.strictEqual(started.reviewMode, 'human')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: started.runId })).state, 'waiting', 'the run is held in review, not completed')

          const inReview = yield* untilItem(item.id, each => each.status === 'review')
          assert.strictEqual(inReview.attention, 'review')
          assert.strictEqual(inReview.claim?.holder.id, 'default', 'the agent holds the item while it is in review')
          assert.includeMembers(
            inReview.links.map(link => `${link.type}:${link.relation}`),
            ['thread:attempt', 'run:attempt', 'review:attempt'],
          )

          const [review] = yield* kernel.invoke(reviewsList, { threadId: started.threadId, status: 'pending' })
          if (review === undefined) return yield* Effect.die('no pending review')
          yield* kernel.invoke(reviewsAccept, { reviewId: review.id })

          const done = yield* untilItem(item.id, each => each.status === 'done')
          assert.isNull(done.claim)
          assert.strictEqual(done.attention, 'none')
          const detail = yield* kernel.invoke(backlogGet, { id: item.id })
          assert.lengthOf(detail.receipts, 1, 'one receipt for the attempt')
          assert.strictEqual(detail.receipts[0]?.runId, started.runId)
          assert.includeMembers(
            detail.activity.map(entry => entry.kind),
            ['created', 'claimed', 'linked', 'moved', 'review'],
          )
          const [first] = (yield* kernel.invoke(messagesList, { thread: started.threadId })).messages
          const prompt = first?.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('') ?? ''
          assert.include(prompt, `b:${item.id}: Fix login`, 'the item is the prompt')
          assert.include(prompt, 'The form drops the password.')
        }),
      )
    }),
  )

  live('a rejected review puts the item back in todo, flagged and unclaimed', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Risky', status: 'todo' })
          const started = yield* kernel.invoke(backlogStart, { id: item.id, wait: true })
          yield* untilItem(item.id, each => each.status === 'review')
          const [review] = yield* kernel.invoke(reviewsList, { threadId: started.threadId, status: 'pending' })
          if (review === undefined) return yield* Effect.die('no pending review')
          yield* kernel.invoke(reviewsReject, { reviewId: review.id, reason: 'wrong approach' })
          const back = yield* untilItem(item.id, each => each.status === 'todo')
          assert.strictEqual(back.attention, 'blocked')
          assert.include(back.attentionNote ?? '', 'wrong approach')
          assert.isNull(back.claim)
        }),
      )
    }),
  )

  live('with reviewMode off the run completes; reconcile moves the item to review, never to done', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }], backlog: { reviewMode: 'off' } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Ungated', status: 'todo' })
          const started = yield* kernel.invoke(backlogStart, { id: item.id, wait: true })
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: started.runId })).state, 'completed')
          const report = yield* kernel.invoke(backlogReconcile, {})
          assert.deepStrictEqual(
            report.runs.map(flag => flag.id),
            [item.id],
          )
          const after = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          assert.strictEqual(after.status, 'review')
          assert.strictEqual(after.attention, 'review')
          assert.lengthOf((yield* kernel.invoke(backlogReconcile, {})).runs, 0, 'reconcile is idempotent')
        }),
      )
    }),
  )

  live('b:<id> in a thread message links the thread and moves a todo item to doing', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Referenced', status: 'todo' })
          const thread = yield* kernel.invoke(threadsCreate, { title: 'chat' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: `picking up b:${item.id} and b:zzzz` }] })
          const moved = yield* untilItem(item.id, each => each.status === 'doing')
          assert.deepStrictEqual(
            moved.links.map(link => [link.type, link.target, link.relation]),
            [['thread', thread.id, 'discussed-in']],
          )
        }),
      )
    }),
  )
})
