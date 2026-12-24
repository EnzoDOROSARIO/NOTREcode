import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { DraftAnnotations } from '../src/draft-annotations.ts'

/**
 * What a page knows about draft annotations before its server says it (owner 2026-12-24): a new one shows from the press
 * and says how its save went, and the ones a message takes leave every view with its text and come back when it fails.
 */

const written = (key: string) => ({ key, threadId: 't1', text: 'the retry loop', comment: 'why three?', messageId: 'm1' })

/** `annotations.add`'s answer: the server names a draft `<participant>:<key>`. */
const answer = (...keys: ReadonlyArray<string>) => ({ annotations: keys.map(key => ({ id: `alice:${key}` })) })

const offline = { _tag: 'Disconnected', message: 'offline' }

const states = (drafts: DraftAnnotations) => drafts.current().local.map(draft => [draft.key, draft.state])

describe('a draft written on this page', () => {
  it.effect('is kept from the press, before the server answered, and goes once the server lists it', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      const server = yield* Deferred.make<ReturnType<typeof answer>>()
      const saving = yield* Effect.forkChild(drafts.save(written('key-1'), Deferred.await(server)), { startImmediately: true })
      assert.deepStrictEqual(states(drafts), [['key-1', 'saving']])
      yield* Deferred.succeed(server, answer('key-1'))
      yield* Fiber.join(saving)
      assert.deepStrictEqual(states(drafts), [['key-1', 'saved']], 'no gap between the answer and the list')
      yield* drafts.seen('t1', ['alice:key-1'])
      assert.deepStrictEqual(states(drafts), [])
    }),
  )

  it.effect('that failed says why, and a retry is the same draft under the same key', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      yield* drafts.save(written('key-1'), Effect.fail(offline))
      assert.deepStrictEqual(states(drafts), [['key-1', 'failed']])
      assert.include(drafts.current().local[0]?.error, 'offline')
      yield* drafts.save(written('key-1'), Effect.succeed(answer('key-1')))
      assert.deepStrictEqual(states(drafts), [['key-1', 'saved']], 'one draft, not two')
      assert.strictEqual(drafts.current().local[0]?.error, '')
    }),
  )

  it.effect('whose answer was lost is not kept beside the copy the server lists', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      yield* drafts.save(written('key-1'), Effect.fail(offline))
      yield* drafts.seen('t1', ['alice:key-1'])
      assert.deepStrictEqual(states(drafts), [], 'it was stored: never highlighted and refused at once')
    }),
  )

  it.effect('is not forgotten while it is being saved when all are deleted: the delete waits for it', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      const server = yield* Deferred.make<ReturnType<typeof answer>>()
      yield* drafts.save(written('key-1'), Effect.fail(offline))
      yield* Effect.forkChild(drafts.save(written('key-2'), Deferred.await(server)), { startImmediately: true })
      const forgetting = yield* Effect.forkChild(drafts.forgetUnsaved('t1'), { startImmediately: true })
      assert.isUndefined(forgetting.pollUnsafe())
      yield* Deferred.succeed(server, answer('key-2'))
      yield* Fiber.join(forgetting)
      assert.deepStrictEqual(states(drafts), [['key-2', 'saved']])
    }),
  )
})

describe('a message that takes drafts with it', () => {
  it.effect('takes them out of every view before its request starts, and keeps them out once it posted', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      const posted = yield* Deferred.make<void>()
      const sent: Array<ReadonlyArray<string>> = []
      const sending = yield* Effect.forkChild(
        drafts.carry({
          ids: ['alice:key-1'],
          send: ids =>
            Effect.andThen(
              Effect.sync(() => sent.push(ids)),
              Deferred.await(posted),
            ),
          carried: () => true,
        }),
        { startImmediately: true },
      )
      assert.isTrue(DraftAnnotations.isTaken(drafts.current(), 'alice:key-1'))
      yield* Deferred.succeed(posted, undefined)
      yield* Fiber.join(sending)
      assert.deepStrictEqual(sent, [['alice:key-1']])
      yield* drafts.seen('t1', ['alice:key-1'])
      assert.isTrue(DraftAnnotations.isTaken(drafts.current(), 'alice:key-1'), 'a list read before the server removed them brings nothing back')
      yield* TestClock.adjust('6 seconds')
      yield* drafts.seen('t1', ['alice:key-1'])
      assert.isFalse(DraftAnnotations.isTaken(drafts.current(), 'alice:key-1'), 'one the server still lists long after was not delivered: it shows')
    }),
  )

  it.effect('that failed, was stopped or carried nothing gives them back', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      const ids = ['alice:key-1', 'alice:key-2']
      const taken = () => ids.map(id => DraftAnnotations.isTaken(drafts.current(), id))
      yield* Effect.flip(drafts.carry({ ids, send: () => Effect.fail(offline), carried: () => true }))
      assert.deepStrictEqual(taken(), [false, false], 'failed')
      yield* drafts.carry({ ids, send: () => Effect.succeed('other'), carried: answer => answer !== 'other' })
      assert.deepStrictEqual(taken(), [false, false], 'carried nothing')
      const stopped = yield* Effect.forkChild(drafts.carry({ ids, send: () => Effect.never, carried: () => true }), { startImmediately: true })
      assert.deepStrictEqual(taken(), [true, true])
      yield* Fiber.interrupt(stopped)
      assert.deepStrictEqual(taken(), [false, false], 'stopped')
    }),
  )

  it.effect('waits for one still being saved and sends the id the server gave it', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      const server = yield* Deferred.make<ReturnType<typeof answer>>()
      yield* Effect.forkChild(drafts.save(written('key-1'), Deferred.await(server)), { startImmediately: true })
      const sending = yield* Effect.forkChild(drafts.carry({ ids: ['local:key-1'], send: ids => Effect.succeed(ids), carried: () => true }), {
        startImmediately: true,
      })
      assert.isTrue(DraftAnnotations.isTaken(drafts.current(), 'local:key-1'), 'gone from the composer at the press all the same')
      assert.isUndefined(sending.pollUnsafe(), 'the message does not leave without it')
      yield* Deferred.succeed(server, answer('key-1'))
      assert.deepStrictEqual(yield* Fiber.join(sending), ['alice:key-1'])
    }),
  )

  it.effect('does not post when one of them cannot be saved, and says what to do', () =>
    Effect.gen(function* () {
      const drafts = new DraftAnnotations()
      const server = yield* Deferred.make<ReturnType<typeof answer>, typeof offline>()
      yield* Effect.forkChild(drafts.save(written('key-1'), Deferred.await(server)), { startImmediately: true })
      const sending = yield* Effect.forkChild(
        Effect.flip(drafts.carry({ ids: ['local:key-1'], send: () => Effect.die('posted without its annotation'), carried: () => true })),
        { startImmediately: true },
      )
      yield* Deferred.fail(server, offline)
      const error = yield* Fiber.join(sending)
      assert.strictEqual(error._tag, 'AnnotationNotSaved')
      assert.include(error.hint, 'Retry')
      assert.isFalse(DraftAnnotations.isTaken(drafts.current(), 'local:key-1'))
      assert.deepStrictEqual(states(drafts), [['key-1', 'failed']])
    }),
  )
})
