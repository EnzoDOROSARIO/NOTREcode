import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { instructionsPlugin, instructionsResolve } from '@notrecode/instructions'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { agent } from '@notrecode/kernel-test/invocation'
import { Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import { spacesSearch } from '../src/index.ts'
import {
  appendPage,
  clientFrom,
  createPage,
  createSpace,
  database,
  linkPage,
  pageDraft,
  pinPage,
  pinnedPages,
  plugins,
  push,
  readPage,
  searchPages,
  settle,
  unpinPage,
} from './harness.ts'

/** The instructions of one thread, from a directory no user file sits in: `globalRoots: []` keeps the machine out. */
const inThread = (thread: string): Invocation => agent('agent:coder', { scope: { thread }, correlationId: thread })

const resolveFor = (kernel: KernelShape, thread: string) =>
  kernel.invoke(instructionsResolve, { cwd: '/tmp', workspaceRoot: '/tmp' }).pipe(
    withInvocation(inThread(thread)),
    Effect.map(resolved => resolved.documents.find(document => document.path === `notrecode:spaces/${thread}`)),
  )

const pinnedKernel = (options: Parameters<typeof plugins>[0] = {}) =>
  makeKernelWithBus([instructionsPlugin({ home: '/tmp', globalRoots: [] }), ...plugins(options)])

/** The pins tests carry the instructions plugin, which reads through the `FileSystem` and `Path` its host provides. */
const pinnedLayer = Layer.mergeAll(database, NodeServices.layer)

describe('spaces: search', () => {
  it('is a query, not a mutation: it changes nothing', () => {
    assert.strictEqual(spacesSearch.kind, 'query')
  })

  it.effect('ranks a title hit above body hits, keeps every term, and carries a snippet', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Risks', text: 'Unknowns.\n' })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'The risks are listed here, and the risks are ranked.\n' })
      yield* createPage(kernel, { space: 'launch', title: 'Budget', text: 'Nothing to see.\n' })

      const found = yield* searchPages(kernel, { query: 'risks' })
      assert.deepStrictEqual(
        found.hits.map(hit => hit.page.title),
        ['Risks', 'Plan'],
        'the title match weighs three, so it comes first, and the page without the word is left out',
      )
      assert.strictEqual(found.hits[0]?.score, 3)
      assert.strictEqual(found.hits[1]?.score, 2)
      assert.include(found.hits[1]?.snippet ?? '', 'risks')
      assert.isAtMost((found.hits[1]?.snippet ?? '').length, 200)

      const both = yield* searchPages(kernel, { query: 'risks unknowns' })
      assert.deepStrictEqual(
        both.hits.map(hit => hit.page.title),
        ['Risks'],
        'every term must appear: the Plan page mentions the risks but not the unknowns',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('narrows to one space, and reads a body it cached at the last revision', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createSpace(kernel, { title: 'Hiring', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Risks first.\n' })
      yield* createPage(kernel, { space: 'hiring', title: 'Loop', text: 'Risks of a long loop.\n' })

      assert.lengthOf((yield* searchPages(kernel, { query: 'risks' })).hits, 2)
      const narrowed = yield* searchPages(kernel, { query: 'risks', space: 'launch' })
      assert.deepStrictEqual(
        narrowed.hits.map(hit => hit.page.path),
        ['launch/plan'],
      )
      // The body is searched as the last revision wrote it, so an append is findable at once.
      yield* appendPage(kernel, { page: 'launch/plan', text: 'A rollback drill.\n' })
      assert.deepStrictEqual(
        (yield* searchPages(kernel, { query: 'rollback' })).hits.map(hit => hit.page.path),
        ['launch/plan'],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('an old page titled after the word outranks a hundred newer body hits', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      // The one page about the word, and the oldest: a prefilter that keeps the newest candidates and ranks later loses it.
      yield* createPage(kernel, { space: 'launch', title: 'Risks', text: 'Unknowns.\n' })
      for (let index = 0; index < 101; index += 1) {
        yield* TestClock.adjust('1 seconds')
        yield* createPage(kernel, { space: 'launch', title: `Note ${index}`, text: `The risks of note ${index}.\n` })
      }

      const found = yield* searchPages(kernel, { query: 'risks' })
      assert.strictEqual(found.hits[0]?.page.title, 'Risks', 'a title hit weighs three, so it comes first however old the page is')
      assert.lengthOf(found.hits, 20, 'the default cap still applies')
    }).pipe(Effect.provide(database)),
  )

  it.effect('reads a term literally: an underscore is a character, not a one-letter wildcard', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      // The page that carries the query's characters, and the oldest: a `_` read as a wildcard matches every code below,
      // and those lookalikes then fill the prefilter's candidates instead of it.
      yield* createPage(kernel, { space: 'launch', title: 'Codes', text: 'the key a_b opens it\n' })
      for (let index = 0; index < 101; index += 1) {
        yield* TestClock.adjust('1 seconds')
        const letter = String.fromCharCode(97 + (index % 10))
        yield* createPage(kernel, { space: 'launch', title: `Key ${index}`, text: `the key a${letter}b opens it\n` })
      }

      assert.deepStrictEqual(
        (yield* searchPages(kernel, { query: 'a_b' })).hits.map(hit => hit.page.title),
        ['Codes'],
        'an underscore is a character of the query, not a one-letter wildcard, and the pages that merely resemble it crowd nothing out',
      )
    }).pipe(Effect.provide(database)),
  )
})

describe('spaces: pins and links', () => {
  it.effect("a thread's pinned pages reach its instructions: an index line, and the text of an inline pin", () =>
    Effect.gen(function* () {
      const kernel = yield* pinnedKernel()
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Index', text: 'INDEXBODYTEXT\n' })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'INLINEBODYTEXT\n' })

      assert.isUndefined(yield* resolveFor(kernel, 'thread-1'), 'a thread with no pin carries no document')

      yield* pinPage(kernel, { thread: 'thread-1', page: 'launch/index' })
      yield* TestClock.adjust('1 seconds')
      yield* pinPage(kernel, { thread: 'thread-1', page: 'launch/plan', mode: 'inline' })
      const document = yield* resolveFor(kernel, 'thread-1')
      assert.isDefined(document)
      const content = document?.content ?? ''
      assert.include(content, '- launch/index — Index')
      assert.include(content, '- launch/plan — Plan (rev 1, 15 characters) [inline]')
      assert.include(content, 'INLINEBODYTEXT', 'an inline pin carries its text')
      assert.notInclude(content, 'INDEXBODYTEXT', 'an index pin carries a title, a path and a revision, no body')
      assert.isUndefined(yield* resolveFor(kernel, 'thread-2'), 'another thread carries none of it')

      const listed = yield* pinnedPages(kernel, 'thread-1')
      assert.deepStrictEqual(
        listed.pins.map(pin => [pin.page.path, pin.mode]),
        [
          ['launch/index', 'index'],
          ['launch/plan', 'inline'],
        ],
      )
      assert.deepStrictEqual(
        (yield* unpinPage(kernel, { thread: 'thread-1', page: 'launch/index' })).pins.map(pin => pin.page.path),
        ['launch/plan'],
      )
    }).pipe(Effect.provide(pinnedLayer)),
  )

  it.effect('the pinned document moves at a human checkpoint, not at every keystroke', () =>
    Effect.gen(function* () {
      const kernel = yield* pinnedKernel({ checkpointSeconds: 60 })
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'One.\n' })
      yield* pinPage(kernel, { thread: 'thread-1', page: 'launch/plan', mode: 'inline' })
      const first = (yield* resolveFor(kernel, 'thread-1'))?.hash
      assert.isDefined(first)

      // A person's first edit: the author changed, so it is checkpointed at once and the document moves.
      const draft = yield* pageDraft(kernel, (yield* readPage(kernel, { page: 'launch/plan' })).page.draftId)
      const editor = clientFrom(draft.state)
      yield* Effect.gen(function* () {
        yield* TestClock.adjust('1 seconds')
        editor.append('Two.\n')
        yield* push(kernel, draft.draft.id, editor)
        yield* settle()
        const afterFirst = (yield* resolveFor(kernel, 'thread-1'))?.hash
        assert.notStrictEqual(afterFirst, first)

        // A second edit inside the window writes no revision, so the document stays where it was.
        yield* TestClock.adjust('1 seconds')
        editor.append('Three.\n')
        yield* push(kernel, draft.draft.id, editor)
        yield* settle()
        assert.strictEqual((yield* resolveFor(kernel, 'thread-1'))?.hash, afterFirst)

        // Past the window, the next edit checkpoints and the document moves again.
        yield* TestClock.adjust('61 seconds')
        editor.append('Four.\n')
        yield* push(kernel, draft.draft.id, editor)
        yield* settle()
        assert.notStrictEqual((yield* resolveFor(kernel, 'thread-1'))?.hash, afterFirst)
      })
    }).pipe(Effect.provide(pinnedLayer)),
  )

  it.effect('a link records which thread used a page, once per message, and the page read shows it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Ship.\n' })

      yield* linkPage(kernel, { page: 'launch/plan', thread: 'thread-9', message: 'msg-1' })
      yield* linkPage(kernel, { page: 'launch/plan', thread: 'thread-9', message: 'msg-1' })
      const linked = yield* linkPage(kernel, { page: 'launch/plan', thread: 'thread-9', message: 'msg-2' })
      assert.deepStrictEqual(
        linked.links.map(link => link.message),
        ['msg-1', 'msg-2'],
        'the same message links once; a second message is a second backlink',
      )
      assert.deepStrictEqual(
        (yield* readPage(kernel, { page: 'launch/plan' })).links.map(link => link.thread),
        ['thread-9', 'thread-9'],
      )
    }).pipe(Effect.provide(database)),
  )
})
