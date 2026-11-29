import { assert, describe, it } from '@effect/vitest'
import { instructionsPlugin, instructionsResolve } from '@maocode/instructions'
import { type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { agent } from '@maocode/kernel-test/invocation'
import { Effect } from 'effect'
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
    Effect.map(resolved => resolved.documents.find(document => document.path === `maocode:spaces/${thread}`)),
  )

const pinnedKernel = (options: Parameters<typeof plugins>[0] = {}) => makeKernel([instructionsPlugin({ home: '/tmp', globalRoots: [] }), ...plugins(options)])

describe('spaces: search', () => {
  it('is a query, not a mutation: it changes nothing', () => {
    assert.strictEqual(spacesSearch.kind, 'query')
  })

  it.effect('ranks a title hit above body hits, keeps every term, and carries a snippet', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel(plugins())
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
      const kernel = yield* makeKernel(plugins())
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
    }).pipe(Effect.provide(database)),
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
    }).pipe(Effect.provide(database)),
  )

  it.effect('a link records which thread used a page, once per message, and the page read shows it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel(plugins())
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
