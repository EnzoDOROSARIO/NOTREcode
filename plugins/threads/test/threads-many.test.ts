import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { type Thread, threadsGet, threadsMany, threadsTitles } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { createThread, database } from './harness.ts'

/** A thread another machine holds, by the reference its plugin answers `threads.get` for. */
const elsewhere = 'elsewhere:thread'

/** Records the references `threads.get` is asked, and answers one of them as a plugin for another machine's threads does. */
const watchedReads = () => {
  const asked: Array<string> = []
  const plugin = definePlugin({
    id: 'watched-reads',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(threadsGet).around({
        name: 'watched-reads',
        band: 'outermost',
        wrap: next => input =>
          Effect.suspend(() => {
            asked.push(input.thread)
            if (input.thread !== elsewhere) return next(input)
            const thread: Thread = {
              id: elsewhere,
              title: 'On another machine',
              project: null,
              createdBy: { id: 'alice', kind: 'human', installation: null },
              createdAt: 1,
              updatedAt: 1,
              archivedAt: null,
              forkedFrom: null,
              importedFrom: null,
            }
            return Effect.succeed(thread)
          }),
      }),
    ]),
  })
  return { asked, plugin }
}

describe('threads.many', () => {
  it.effect('reads the threads it finds and names the ids no thread answers', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const existing = yield* createThread(kernel, { title: 'Existing' })
      const answer = yield* kernel.invoke(threadsMany, { threads: [existing.id, 'unknown'] })

      assert.deepStrictEqual(
        answer.threads.map(thread => thread.id),
        [existing.id],
      )
      assert.deepStrictEqual(answer.missing, ['unknown'])
    }).pipe(Effect.provide(database)),
  )

  it.effect('answers each reference as threads.get does, and asks it only for those no local row has', () =>
    Effect.gen(function* () {
      const reads = watchedReads()
      const kernel = yield* makeKernelWithBus([threadsPlugin, reads.plugin])
      const created = yield* Effect.forEach(
        Array.from({ length: 30 }, (_, index) => `Thread ${index}`),
        title => createThread(kernel, { title }),
      )
      // Newest first, one twice, with a prefix, an id nothing has, one too short to resolve and a thread of another machine between them.
      const ids = created.map(thread => thread.id).toReversed()
      const prefix = (created[4]?.id ?? '').slice(0, 13)
      const others = [prefix, 'unknown-thread-id', 'ab', elsewhere]
      const refs = [...ids.slice(0, 10), ...others, ...ids.slice(10), ...ids.slice(0, 1)]

      const alone = yield* Effect.forEach([...new Set(refs)], ref =>
        kernel.invoke(threadsGet, { thread: ref }).pipe(
          Effect.map(thread => ({ ref, thread })),
          Effect.orElseSucceed(() => ({ ref, thread: undefined })),
        ),
      )
      reads.asked.length = 0
      const many = yield* kernel.invoke(threadsMany, { threads: refs })
      assert.deepStrictEqual([...reads.asked].sort(), [...others].sort())
      reads.asked.length = 0
      const titles = yield* kernel.invoke(threadsTitles, { threads: refs })
      assert.deepStrictEqual([...reads.asked].sort(), [...others].sort())

      assert.deepStrictEqual(
        many.threads,
        alone.flatMap(entry => (entry.thread === undefined ? [] : [entry.thread])),
      )
      assert.deepStrictEqual(
        many.missing,
        alone.flatMap(entry => (entry.thread === undefined ? [entry.ref] : [])),
      )
      assert.deepStrictEqual(
        titles.threads,
        alone.flatMap(({ ref, thread }) =>
          thread === undefined
            ? []
            : [{ ref, id: thread.id, title: thread.title, project: thread.project, createdBy: thread.createdBy, updatedAt: thread.updatedAt }],
        ),
      )
    }).pipe(Effect.provide(database)),
  )
})
