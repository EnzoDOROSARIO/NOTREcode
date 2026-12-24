// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'
import { compose } from '@notrecode/threads/web/mention-composer'
import { projectsMentionSource, threadsMentionSource } from '@notrecode/threads/ui-metadata'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Deferred, Effect, Queue, Schema, Stream } from 'effect'

/**
 * Typing on in an `@` mention keeps the rows on screen until the new ones come. A quick source that matches nothing
 * answers first, while a slower one is still out: swapping the rows for "Searching…" there made the list shrink to
 * one line and grow back. The composer is mounted for real on a client whose answers the test hands out one by one.
 */

interface Call {
  readonly operation: string
  readonly answer: Deferred.Deferred<Schema.Json>
}

/** A client that knows the threads and projects sources, and leaves every lookup in `calls` until the test answers it. */
const waiting = (calls: Queue.Queue<Call>): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: operation =>
    Schema.decodeUnknownEffect(operation.output)(operation.id === uiContributions.id ? [threadsMentionSource, projectsMentionSource] : []).pipe(Effect.orDie),
  invokeById: operation =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<Schema.Json>()
      yield* Queue.offer(calls, { operation, answer })
      return yield* Deferred.await(answer)
    }),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

/** Every fiber here runs in this process and waits on nothing outside it, so a bounded number of turns drains them. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 100 }))

/** The composer's field with its list bound to it, and the lookups a draft sends. */
const mounted = Effect.gen(function* () {
  defineComposerEditor()
  const field = document.createElement(ComposerEditor.tag)
  assert.instanceOf(field, ComposerEditor)
  const form = document.createElement('form')
  form.append(field)
  const element = document.createElement('div')
  element.dataset.thread = 'thread-1'
  const column = document.createElement('div')
  column.append(element, form)
  document.body.replaceChildren(column)
  const calls = yield* Queue.unbounded<Call>()
  yield* compose({ element }).pipe(Stream.runDrain, Effect.provideService(KernelClient, waiting(calls)), Effect.forkScoped)
  yield* settle

  /** Types a draft and hands back the answer of each lookup it sent, by operation. */
  const type = (draft: string) =>
    Effect.gen(function* () {
      field.value = draft
      field.setSelectionRange(draft.length, draft.length)
      field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      const sent = [yield* Queue.take(calls), yield* Queue.take(calls)]

      return (operation: string, answer: Schema.Json) =>
        Effect.gen(function* () {
          const call = sent.find(entry => entry.operation === operation)
          assert.isDefined(call, `${operation} was asked`)
          if (call !== undefined) yield* Deferred.succeed(call.answer, answer)
          yield* settle
        })
    })
  return { type }
})

const list = () => {
  const menu = document.querySelector('#mentions')
  return {
    nodes: [...(menu?.childNodes ?? [])],
    rows: [...(menu?.querySelectorAll('[role="option"]') ?? [])].map(row => row.getAttribute('data-target')),
    text: menu?.textContent ?? '',
    busy: menu?.getAttribute('aria-busy') ?? null,
  }
}

const thread = { id: 't1', title: 'alpha', project: '/work', updatedAt: 0 }
const threads = threadsMentionSource.operation
const projects = projectsMentionSource.operation

/** `read @al` with the thread it matches on screen, every source answered. */
const opened = Effect.gen(function* () {
  const { type } = yield* mounted
  const answer = yield* type('read @al')
  yield* answer(threads, { threads: [thread] })
  yield* answer(projects, { projects: [] })
  assert.deepStrictEqual([list().rows, list().busy], [['t1'], 'false'])

  return type
})

describe('the rows of an @ list while the person types on', () => {
  it.effect('a quick source that finds nothing leaves the shown rows as they are until a slower one answers', () =>
    Effect.gen(function* () {
      const type = yield* opened
      const before = list()
      const answer = yield* type('read @alz')
      yield* answer(threads, { threads: [thread] })
      // The very same nodes, none added and none gone: the list has nothing to change its height with.
      const held = list()
      assert.deepStrictEqual([held.rows, held.text], [before.rows, before.text])
      assert.isTrue(held.nodes.length === before.nodes.length && held.nodes.every((node, index) => node === before.nodes[index]))
      assert.strictEqual(held.busy, 'true')
      yield* answer(projects, { projects: [{ name: 'alz', path: '/work/alz' }] })
      assert.deepStrictEqual([list().rows, list().busy], [['/work/alz'], 'false'])
    }),
  )

  it.effect('an answer to the letter before, landing as the next one is typed, does not close the list', () =>
    Effect.gen(function* () {
      const type = yield* opened
      const before = list()
      const late = yield* type('read @alp')
      const field = document.querySelector(ComposerEditor.tag)
      assert.instanceOf(field, ComposerEditor)
      // The letter is in the field and its event has not been read yet: that is when the answer to `@alp` lands.
      field.value = 'read @alph'
      field.setSelectionRange(10, 10)
      yield* late(threads, { threads: [thread] })
      assert.deepStrictEqual([list().rows, list().busy], [before.rows, 'true'])
      const answer = yield* type('read @alph')
      assert.deepStrictEqual([list().rows, list().busy], [before.rows, 'true'])
      yield* answer(threads, { threads: [thread] })
      yield* answer(projects, { projects: [] })
      assert.deepStrictEqual([list().rows, list().busy], [['t1'], 'false'])
    }),
  )

  it.effect('a letter typed and taken back while its answer landed asks again, so the list does not stay busy', () =>
    Effect.gen(function* () {
      const type = yield* opened
      const late = yield* type('read @alp')
      const field = document.querySelector(ComposerEditor.tag)
      assert.instanceOf(field, ComposerEditor)
      field.value = 'read @alph'
      field.setSelectionRange(10, 10)
      yield* late(threads, { threads: [thread] })
      yield* late(projects, { projects: [] })
      // Back to the draft whose answers were just dropped: without a second read nothing would ever replace the rows.
      const answer = yield* type('read @alp')
      yield* answer(threads, { threads: [thread] })
      yield* answer(projects, { projects: [] })
      assert.deepStrictEqual([list().rows, list().busy], [['t1'], 'false'])
    }),
  )

  it.effect('once every source answered and nothing matches, the list says so', () =>
    Effect.gen(function* () {
      const type = yield* opened
      const answer = yield* type('read @alz')
      yield* answer(threads, { threads: [] })
      yield* answer(projects, { projects: [] })
      assert.deepStrictEqual([list().rows, list().text, list().busy], [[], 'No match', 'false'])
    }),
  )
})
