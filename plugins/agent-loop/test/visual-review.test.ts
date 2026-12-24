import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsArchive, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { questionsAnswer, questionsAsk, questionsGet, questionsReviewed, questionsWithdraw } from '../src/question-contracts.ts'
import { scratch, session } from './harness.ts'

const Stored = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))
const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const page = (kernel: KernelShape, name: string) =>
  Effect.flatMap(kernel.invokeEncoded('artifacts.put', { text: `<h1>${name}</h1>`, mediaType: 'text/html', name: `${name}.html` }), Stored)

const remove = (kernel: KernelShape, id: string) => kernel.invokeEncoded('artifacts.remove', { id, confirm: true })

/** Waits until `check` holds on a fresh read: the sweep writes from its own fiber. */
const eventually = <A, E, R>(read: Effect.Effect<A, E, R>, check: (value: A) => boolean) =>
  Effect.gen(function* () {
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- polls another fiber's writes, yielding between reads
    while (true) {
      const value = yield* read
      if (check(value)) return value
      yield* Effect.yieldNow
    }
  })

/** A sweep passed: a plain question asked after the review in the same thread was withdrawn or timed out by it. */
const swept = (kernel: KernelShape, threadId: string, archive: boolean) =>
  Effect.gen(function* () {
    const plain = yield* kernel.invoke(questionsAsk, {
      questions: [{ question: 'Which cache?', options: [{ label: 'Redis', recommended: true }] }],
      threadId,
      timeoutSeconds: 1,
      wait: false,
    })
    if (archive) yield* kernel.invoke(threadsArchive, { thread: threadId })
    yield* eventually(kernel.invoke(questionsGet, { id: plain.questionId }), found => found.status !== 'open')
  })

const withRuntime = <A, E>(use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const opened = yield* Deferred.make<SqlClient.SqlClient>()
    const database = definePlugin({
      id: 'fixture-database',
      version: '1.0.0',
      setup: Effect.gen(function* () {
        yield* Deferred.succeed(opened, yield* SqlClient.SqlClient)

        return []
      }),
    })

    return yield* session(
      {
        home: dirs.home,
        workspace: dirs.workspace,
        turns: [],
        agentLoop: { questions: { pollMillis: 10, sweepMillis: 20 } },
        plugins: [database],
      },
      Effect.flatMap(Deferred.await(opened), use),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

// Owner 2026-12-24: no picture meant for a look goes before a person looked. The store and the questions are the real plugins.
describe('a visual review', () => {
  it.live('keeps its page and pictures from being deleted while it is open, and names itself', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const shown = yield* page(kernel, 'header')
        const shot = yield* Effect.flatMap(kernel.invokeEncoded('artifacts.put', { base64: picture }), Stored)
        const asked = yield* kernel.invoke(questionsAsk, {
          questions: [{ question: 'Is the new header good?', review: { page: shown.id, pictures: [`artifact:${shot.id}`] } }],
          threadId: thread.id,
        })
        assert.strictEqual(asked.status, 'open', 'no call waits on a review')
        const review = yield* kernel.invoke(questionsGet, { id: asked.questionId })
        assert.deepStrictEqual(
          review.options.map(option => option.label),
          ['Good', 'Change this', 'Later'],
        )

        for (const id of [shown.id, shot.id]) {
          const refused = yield* Effect.flip(remove(kernel, id))
          assert.include(JSON.stringify(refused), asked.questionId, 'the refusal says which review')
        }

        const later = yield* kernel.invoke(questionsAnswer, { id: asked.questionId, selected: ['Later'] })
        assert.strictEqual(later.status, 'open')
        yield* Effect.flip(remove(kernel, shot.id))
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [shown.id, shot.id] })).reviewed, [])

        yield* Effect.flip(kernel.invoke(questionsAnswer, { id: asked.questionId, selected: ['Change this'] }))
        const answered = yield* kernel.invoke(questionsAnswer, { id: asked.questionId, custom: 'less padding' })
        assert.deepNestedInclude(answered, { status: 'answered', 'answer.selected': ['Change this'], 'answer.custom': 'less padding' })
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [shown.id, shot.id] })).reviewed, [shown.id, shot.id])
        yield* remove(kernel, shot.id)
      }),
    ),
  )

  it.live('stays open when its thread is archived', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const shown = yield* page(kernel, 'archived')
        const asked = yield* kernel.invoke(questionsAsk, { questions: [{ question: 'Good?', review: { page: shown.id } }], threadId: thread.id })
        yield* swept(kernel, thread.id, true)
        assert.strictEqual((yield* kernel.invoke(questionsGet, { id: asked.questionId })).status, 'open')
        yield* Effect.flip(remove(kernel, shown.id))
      }),
    ),
  )

  it.live('is never answered by a timeout', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const shown = yield* page(kernel, 'timeout')
        const asked = yield* kernel.invoke(questionsAsk, {
          questions: [{ question: 'Good?', review: { page: shown.id } }],
          threadId: thread.id,
          timeoutSeconds: 1,
        })
        yield* swept(kernel, thread.id, false)
        assert.strictEqual((yield* kernel.invoke(questionsGet, { id: asked.questionId })).status, 'open')
      }),
    ),
  )

  it.live('withdrawn, its files count as not looked at and no clean-up takes them, but deleting one by its id works', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        // Its own lifetime is over at once, so only a holder keeps it.
        const shown = yield* Effect.flatMap(
          kernel.invokeEncoded('artifacts.put', { text: '<h1>withdrawn</h1>', mediaType: 'text/html', holder: 'fixture:maker' }),
          Stored,
        )
        const asked = yield* kernel.invoke(questionsAsk, { questions: [{ question: 'Good?', review: { page: shown.id } }], threadId: thread.id })
        yield* kernel.invokeEncoded('artifacts.release', { holder: 'fixture:maker', confirm: true })
        yield* kernel.invoke(questionsWithdraw, { id: asked.questionId })
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [shown.id] })).reviewed, [])
        yield* kernel.invokeEncoded('artifacts.prune', { confirm: true })
        yield* remove(kernel, shown.id)
      }),
    ),
  )

  it.live('whose record cannot be read counts as not looked at, and does not hide another one', () =>
    withRuntime(sql =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const good = (name: string) =>
          Effect.gen(function* () {
            const shown = yield* page(kernel, name)
            const asked = yield* kernel.invoke(questionsAsk, { questions: [{ question: `${name}?`, review: { page: shown.id } }], threadId: thread.id })
            yield* kernel.invoke(questionsAnswer, { id: asked.questionId, selected: ['Good'] })

            return { page: shown.id, question: asked.questionId }
          })
        const broken = yield* good('broken')
        const fine = yield* good('fine')
        yield* sql`UPDATE inbox_questions SET question = replace(question, '"createdAt":', '"createdWhen":') WHERE id = ${broken.question}`
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [broken.page, fine.page] })).reviewed, [fine.page])
      }),
    ),
  )
})
