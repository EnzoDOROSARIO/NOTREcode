import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsArchive, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { withInvocation } from '@notrecode/kernel/invocation'
import { agent } from '@notrecode/kernel-test/invocation'
import {
  questionsAnswer,
  questionsAsk,
  questionsGet,
  questionsMark,
  questionsReplacePicture,
  questionsReviewed,
  questionsSendReview,
  questionsWithdraw,
} from '../src/question-contracts.ts'
import { scratch, session } from './harness.ts'

const Stored = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))
const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** A stored picture of its own: the store reads the type from the first bytes, so what follows them tells two apart. */
const shot = (kernel: KernelShape, name: string, holder?: string) =>
  Effect.flatMap(
    kernel.invokeEncoded('artifacts.put', {
      base64: btoa(`${atob(picture)}${name}`),
      name: `${name}.png`,
      ...(holder === undefined ? {} : { holder }),
    }),
    Stored,
  )

/** One change's answer as the window gives it: about the pictures it shows, on top of the answer it shows. */
const mark = (kernel: KernelShape, id: string, change: number, answer: { readonly verdict: 'good' | 'change'; readonly words?: string }) =>
  Effect.flatMap(kernel.invoke(questionsGet, { id }), question => {
    const shown = question.review?.changes[change]
    return kernel.invoke(questionsMark, {
      id,
      change,
      verdict: answer.verdict,
      words: answer.words ?? '',
      after: shown?.after ?? '',
      before: shown?.before ?? null,
      seen: shown?.mark?.at ?? null,
    })
  })

const send = (kernel: KernelShape, id: string) =>
  Effect.flatMap(kernel.invoke(questionsGet, { id }), question =>
    kernel.invoke(questionsSendReview, { id, seen: question.review?.changes.map(change => change.mark?.at ?? null) ?? [] }),
  )

/** An open review of `count` changes, each a picture before and after. */
const reviewOf = Effect.fn('test review')(function* (kernel: KernelShape, count: number) {
  const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
  const changes = yield* Effect.forEach(
    Array.from({ length: count }, (_, index) => String(index)),
    name =>
      Effect.gen(function* () {
        const before = yield* shot(kernel, `before-${name}`)
        const after = yield* shot(kernel, `after-${name}`)

        return { title: `Change ${name}`, before: before.id, after: after.id }
      }),
  )
  const asked = yield* kernel.invoke(questionsAsk, { questions: [{ question: 'Good?', review: { changes } }], threadId: thread.id })

  return { id: asked.questionId, changes }
})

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
  it.live('keeps its pictures from being deleted while it is open, and names itself', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const before = yield* shot(kernel, 'before')
        const after = yield* shot(kernel, 'after')
        const asked = yield* kernel.invoke(questionsAsk, {
          questions: [{ question: 'Is the new header good?', review: { changes: [{ title: 'Header', before: before.id, after: `artifact:${after.id}` }] } }],
          threadId: thread.id,
        })
        assert.strictEqual(asked.status, 'open', 'no call waits on a review')
        const review = yield* kernel.invoke(questionsGet, { id: asked.questionId })
        assert.deepStrictEqual(
          review.options.map(option => option.label),
          ['Good', 'Change this', 'Later'],
        )

        for (const id of [before.id, after.id]) {
          const refused = yield* Effect.flip(remove(kernel, id))
          assert.include(JSON.stringify(refused), asked.questionId, 'the refusal says which review')
        }

        const later = yield* kernel.invoke(questionsAnswer, { id: asked.questionId, selected: ['Later'] })
        assert.strictEqual(later.status, 'open')
        yield* Effect.flip(remove(kernel, after.id))
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [before.id, after.id] })).reviewed, [])

        assert.include(JSON.stringify(yield* Effect.flip(kernel.invoke(questionsAnswer, { id: asked.questionId, selected: ['Good'] }))), 'change by change')
        yield* mark(kernel, asked.questionId, 0, { verdict: 'change', words: 'less padding' })
        const answered = yield* send(kernel, asked.questionId)
        assert.deepNestedInclude(answered, { status: 'answered', 'answer.selected': ['Change this'], 'answer.custom': '1. Header: less padding' })
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [before.id, after.id] })).reviewed, [before.id, after.id])
        yield* remove(kernel, after.id)
      }),
    ),
  )

  it.live('stays open when its thread is archived', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const shown = yield* shot(kernel, 'archived')
        const asked = yield* kernel.invoke(questionsAsk, {
          questions: [{ question: 'Good?', review: { changes: [{ title: 'Header', after: shown.id }] } }],
          threadId: thread.id,
        })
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
        const shown = yield* shot(kernel, 'timeout')
        const asked = yield* kernel.invoke(questionsAsk, {
          questions: [{ question: 'Good?', review: { changes: [{ title: 'Header', after: shown.id }] } }],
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
        const shown = yield* shot(kernel, 'withdrawn', 'fixture:maker')
        const asked = yield* kernel.invoke(questionsAsk, {
          questions: [{ question: 'Good?', review: { changes: [{ title: 'Header', after: shown.id }] } }],
          threadId: thread.id,
        })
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
            const shown = yield* shot(kernel, name)
            const asked = yield* kernel.invoke(questionsAsk, {
              questions: [{ question: `${name}?`, review: { changes: [{ title: 'Header', after: shown.id }] } }],
              threadId: thread.id,
            })
            yield* mark(kernel, asked.questionId, 0, { verdict: 'good' })
            yield* send(kernel, asked.questionId)

            return { shown: shown.id, question: asked.questionId }
          })
        const broken = yield* good('broken')
        const fine = yield* good('fine')
        yield* sql`UPDATE inbox_questions SET question = replace(question, '"createdAt":', '"createdWhen":') WHERE id = ${broken.question}`
        assert.deepStrictEqual((yield* kernel.invoke(questionsReviewed, { ids: [broken.shown, fine.shown] })).reviewed, [fine.shown])
      }),
    ),
  )

  it.live('is refused when it could not show a picture, and then holds nothing', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'New header' })
        const shown = yield* shot(kernel, 'kept')
        const text = yield* Effect.flatMap(kernel.invokeEncoded('artifacts.put', { text: 'not a picture', name: 'note.txt' }), Stored)
        const ask = (after: string) =>
          kernel.invoke(questionsAsk, {
            questions: [{ question: 'Good?', review: { changes: [{ title: 'Header', before: shown.id, after }] } }],
            threadId: thread.id,
          })

        assert.include(JSON.stringify(yield* Effect.flip(ask(text.id))), 'not a picture')
        assert.include(JSON.stringify(yield* Effect.flip(ask('nowhere'))), 'QuestionRefused')
        yield* remove(kernel, shown.id)
      }),
    ),
  )

  it.live('keeps every answer as it is given, also of two windows, and never writes one over another', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const { id, changes } = yield* reviewOf(kernel, 2)
        const shown = (index: number) => ({ id, change: index, after: changes[index]?.after ?? '', before: changes[index]?.before ?? null, words: '' })
        // Both windows opened before any answer, so both saw none.
        yield* kernel.invoke(questionsMark, { ...shown(0), verdict: 'good', seen: null })
        yield* kernel.invoke(questionsMark, { ...shown(1), verdict: 'change', words: 'More room', seen: null })
        const crossed = yield* Effect.flip(kernel.invoke(questionsMark, { ...shown(0), verdict: 'change', words: 'No', seen: null }))
        assert.include(JSON.stringify(crossed), 'another window saved a different answer')
        const stored = (yield* kernel.invoke(questionsGet, { id })).review?.changes ?? []
        assert.deepStrictEqual(
          stored.map(change => [change.mark?.verdict, change.mark?.words]),
          [
            ['good', ''],
            ['change', 'More room'],
          ],
        )
        // Sent from a window that shows an older answer: nothing goes out.
        const seen = stored.map(change => change.mark?.at ?? null)
        yield* mark(kernel, id, 0, { verdict: 'change' })
        assert.include(JSON.stringify(yield* Effect.flip(kernel.invoke(questionsSendReview, { id, seen }))), 'another window changed an answer')
        const sent = yield* send(kernel, id)
        assert.strictEqual(sent.answer?.custom, '1. Change 0: change this (no words given)\n2. Change 1: More room')
      }),
    ),
  )

  it.live('is sent only once every change has an answer', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const { id } = yield* reviewOf(kernel, 3)
        yield* mark(kernel, id, 1, { verdict: 'good' })
        assert.include(JSON.stringify(yield* Effect.flip(send(kernel, id))), '2 of 3 changes have no answer yet')
        assert.strictEqual((yield* kernel.invoke(questionsGet, { id })).status, 'open')
      }),
    ),
  )

  it.live('asks again with the reason when a picture is replaced, and keeps the earlier picture and answer', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const { id, changes } = yield* reviewOf(kernel, 1)
        const old = changes[0]?.after ?? ''
        yield* mark(kernel, id, 0, { verdict: 'change', words: 'Cut off' })
        const fresh = yield* shot(kernel, 'fresh')
        const replace = kernel.invoke(questionsReplacePicture, { id, change: 0, after: fresh.id, why: 'the header was cut off' })
        const other = agent('agent:other', { scope: {}, correlationId: 'other' })
        assert.include(JSON.stringify(yield* Effect.flip(replace.pipe(withInvocation(other)))), 'only the agent that asked')
        const replaced = (yield* replace).review?.changes[0]
        assert.deepNestedInclude(replaced, {
          after: fresh.id,
          mark: null,
          'replaced.why': 'the header was cut off',
          'replaced.earlier.after': old,
          'replaced.earlier.words': 'Cut off',
        })
        const late = { id, change: 0, verdict: 'good' as const, words: '', after: old, before: changes[0]?.before ?? null, seen: null }
        assert.include(JSON.stringify(yield* Effect.flip(kernel.invoke(questionsMark, late))), 'the picture was replaced')
        for (const picture of [old, fresh.id]) yield* Effect.flip(remove(kernel, picture))
      }),
    ),
  )

  it.live('is answered and sent by a person only', () =>
    withRuntime(() =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const { id } = yield* reviewOf(kernel, 1)
        const caller = agent('agent:coder', { scope: {}, correlationId: 'mark' })
        assert.include(JSON.stringify(yield* Effect.flip(mark(kernel, id, 0, { verdict: 'good' }).pipe(withInvocation(caller)))), 'a person’s decision')
        yield* mark(kernel, id, 0, { verdict: 'good' })
        assert.include(JSON.stringify(yield* Effect.flip(send(kernel, id).pipe(withInvocation(caller)))), 'a person’s decision')
      }),
    ),
  )
})
