import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Option, Path } from 'effect'
import { JjState } from '../src/jj-state.ts'

/** A folder with jj's operation heads as files, and the way to move them; no jj runs here. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const heads = path.join(root, '.jj', 'repo', 'op_heads', 'heads')
  yield* fs.makeDirectory(heads, { recursive: true })
  yield* fs.writeFileString(path.join(heads, 'first'), '')

  return {
    root,
    heads,
    moveTo: (head: string) =>
      Effect.gen(function* () {
        for (const old of yield* fs.readDirectory(heads)) yield* fs.remove(path.join(heads, old))
        yield* fs.writeFileString(path.join(heads, head), '')
      }),
  }
})

const counted = () => {
  const count = { runs: 0 }
  return { count, read: Effect.sync(() => (count.runs += 1)) }
}

describe('reads of a jj repository that did not move', () => {
  it.effect('one answer holds until the heads change, or something else is asked', () =>
    Effect.gen(function* () {
      const { root, moveTo } = yield* repository
      const { read } = counted()
      const unmoved = JjState.makeUnmovedReads<number, never>({ atMost: 10 })
      assert.strictEqual(yield* unmoved({ root, name: 'log', read }), 1)
      assert.strictEqual(yield* unmoved({ root, name: 'log', read }), 1)
      yield* moveTo('second')
      assert.strictEqual(yield* unmoved({ root, name: 'log', read }), 2)
      assert.strictEqual(yield* unmoved({ root, name: 'log', asked: 'another revision', read }), 3)
      assert.strictEqual(yield* unmoved({ root, name: 'bookmarks', read }), 4)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a second workspace follows the heads of the repository it names', () =>
    Effect.gen(function* () {
      const { root, moveTo } = yield* repository
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const second = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(second, '.jj'))
      yield* fs.writeFileString(path.join(second, '.jj', 'repo'), path.join(root, '.jj', 'repo'))
      assert.deepStrictEqual(yield* JjState.operationHeads(second), Option.some('first'))
      yield* moveTo('second')
      assert.deepStrictEqual(yield* JjState.operationHeads(second), Option.some('second'))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('without a marker to read, every call reads', () =>
    Effect.gen(function* () {
      const { root, heads } = yield* repository
      const fs = yield* FileSystem.FileSystem
      const { count, read } = counted()
      const unmoved = JjState.makeUnmovedReads<number, never>({ atMost: 10 })
      yield* fs.remove(heads, { recursive: true })
      yield* unmoved({ root, name: 'log', read })
      yield* unmoved({ root, name: 'log', read })
      yield* fs.makeDirectory(heads)
      yield* unmoved({ root, name: 'log', read })
      yield* unmoved({ root, name: 'log', read })
      assert.strictEqual(count.runs, 4)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('callers share a running read, and one that gives up does not stop it', () =>
    Effect.gen(function* () {
      const { root } = yield* repository
      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const { count, read } = counted()
      const slow = Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)), Effect.andThen(read))
      const unmoved = JjState.makeUnmovedReads<number, never>({ atMost: 10 })
      const first = yield* Effect.forkChild(unmoved({ root, name: 'log', read: slow }))
      yield* Deferred.await(started)
      const beside = yield* Effect.forkChild(unmoved({ root, name: 'log', read: slow }))
      yield* Fiber.interrupt(first)
      yield* Deferred.succeed(release, undefined)
      assert.strictEqual(yield* Fiber.join(beside), 1)
      assert.strictEqual(count.runs, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a failed read is not kept, and neither is the answer read longest ago', () =>
    Effect.gen(function* () {
      const { root } = yield* repository
      const { count, read } = counted()
      const unmoved = JjState.makeUnmovedReads<number, string>({ atMost: 2 })
      assert.strictEqual(yield* Effect.flip(unmoved({ root, name: 'a', read: Effect.fail('no') })), 'no')
      for (const name of ['a', 'b', 'c']) yield* unmoved({ root, name, read })
      assert.strictEqual(count.runs, 3)
      yield* unmoved({ root, name: 'c', read })
      assert.strictEqual(count.runs, 3)
      yield* unmoved({ root, name: 'a', read })
      assert.strictEqual(count.runs, 4)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
