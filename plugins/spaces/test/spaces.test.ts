import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'

import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import {
  appendPage,
  createPage,
  createSpace,
  database,
  getSpace,
  firstOf,
  historyPage,
  listSpaces,
  movePage,
  patchPage,
  readPage,
  removeSpace,
  removePage,
  renamePage,
  restorePage,
  scopeOf,
  writePage,
} from './harness.ts'
import { plugins } from './harness.ts'

describe('spaces: the page tree', () => {
  it.effect('creates a space and a nested page, then reads the page by path', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernelWithBus(plugins())

      const created = yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      assert.strictEqual(created.space.slug, 'launch', 'the slug comes from the title')
      assert.deepStrictEqual(created.space.scope, { kind: 'thread', ref: 'thread-1' })
      assert.strictEqual(created.space.createdBy, 'agent:coder')

      const plan = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Ship the launch.\n' })
      assert.strictEqual(plan.page.path, 'launch/plan')
      assert.strictEqual(plan.page.parentId, null)
      assert.strictEqual(plan.text, 'Ship the launch.\n')
      assert.strictEqual(plan.version, 0, 'a page starts at log position zero')
      assert.strictEqual(plan.rev, 1, 'creating the page writes its first revision')

      const risks = yield* createPage(kernel, { space: 'launch', parent: 'launch/plan', title: 'Risks', text: 'Unknowns.\n' })
      assert.strictEqual(risks.page.path, 'launch/plan/risks')
      assert.strictEqual(risks.page.parentId, plan.page.id)

      // The same page, by path and by id: one address, two spellings.
      const byPath = yield* readPage(kernel, { page: 'launch/plan/risks' })
      assert.strictEqual(byPath.page.id, risks.page.id)
      assert.strictEqual(byPath.text, 'Unknowns.\n')
      const byId = yield* readPage(kernel, { page: plan.page.id })
      assert.strictEqual(byId.page.path, 'launch/plan')

      const tree = yield* getSpace(kernel, 'launch')
      assert.deepStrictEqual(
        tree.pages.map(page => page.path),
        ['launch/plan', 'launch/plan/risks'],
        'the tree carries every page, without its body',
      )
      assert.isFalse('text' in firstOf(tree.pages), 'spaces.get never reads a body')

      const listed = yield* listSpaces(kernel, {})
      assert.deepStrictEqual(
        listed.spaces.map(space => space.slug),
        ['launch'],
      )
      const byScope = yield* listSpaces(kernel, { scope: { kind: 'thread', ref: 'thread-1' } })
      assert.strictEqual(byScope.spaces.length, 1, 'a scope filter keeps the spaces of that scope')
      assert.deepStrictEqual(yield* scopeOf(kernel, { spaceId: 'launch' }), { thread: 'thread-1', project: null })
      assert.deepStrictEqual(yield* scopeOf(kernel, { page: 'launch/plan' }), { thread: 'thread-1', project: null }, 'guards can ask about a page')
    }).pipe(Effect.provide(database)),
  )

  it.effect('gives two pages with one title distinct slugs and paths', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      const first = yield* createPage(kernel, { space: 'launch', title: 'Plan' })
      const second = yield* createPage(kernel, { space: 'launch', title: 'Plan' })
      assert.deepStrictEqual([first.page.slug, second.page.slug], ['plan', 'plan-2'])
      assert.deepStrictEqual([first.page.path, second.page.path], ['launch/plan', 'launch/plan-2'])
    }).pipe(Effect.provide(database)),
  )

  it.effect('refuses an unknown page and names the pages that do exist', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan' })
      const missing = yield* Effect.flip(readPage(kernel, { page: 'launch/plans' }))
      assert.strictEqual(missing._tag, 'PageNotFound')
      assert.include(missing._tag === 'PageNotFound' ? missing.hint : '', 'launch/plan')
    }).pipe(Effect.provide(database)),
  )
})

describe('spaces: server-side page edits', () => {
  it.effect('writes the whole body and fails PageChangedSinceRead when the page moved', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'one\n' })

      const first = yield* writePage(kernel, { page: 'launch/plan', text: 'two\n', baseVersion: created.version })
      assert.strictEqual(first.text, 'two\n')
      assert.strictEqual(first.rev, 2)
      assert.strictEqual(first.version, 1)

      // The caller read version 0 and never saw the write above: the whole body must not overwrite it silently.
      const refused = yield* Effect.flip(writePage(kernel, { page: 'launch/plan', text: 'three\n', baseVersion: created.version }))
      assert.strictEqual(refused._tag, 'PageChangedSinceRead')
      if (refused._tag === 'PageChangedSinceRead') {
        assert.strictEqual(refused.page, 'launch/plan')
        assert.strictEqual(refused.expected, 0)
        assert.strictEqual(refused.actual, 1)
        assert.include(refused.hint, 'spaces.page.read')
      }
      const unchanged = yield* readPage(kernel, { page: 'launch/plan' })
      assert.strictEqual(unchanged.text, 'two\n', 'a refused write changes nothing')
      assert.strictEqual(unchanged.rev, 2, 'and writes no revision')
    }).pipe(Effect.provide(database)),
  )

  it.effect('appends and patches text, and refuses an ambiguous patch anchor without changing the page', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: '# Plan\n\n## Steps\n\n- one\n' })

      const appended = yield* appendPage(kernel, { page: 'launch/plan', text: '- two' })
      assert.strictEqual(appended.text, '# Plan\n\n## Steps\n\n- one\n- two\n')
      const under = yield* appendPage(kernel, { page: 'launch/plan', text: '- three', under: 'Steps' })
      assert.include(under.text, '- two\n- three')

      const patched = yield* patchPage(kernel, { page: 'launch/plan', edits: [{ find: '## Steps', replace: '## Checklist' }] })
      assert.include(patched.text, '## Checklist')

      const ambiguous = yield* Effect.flip(
        patchPage(kernel, {
          page: 'launch/plan',
          edits: [
            { find: '- one', replace: '- ONE' },
            { find: '\n\n', replace: '\n\n\n' },
          ],
        }),
      )
      assert.strictEqual(ambiguous._tag, 'PatchAnchorFailed')
      if (ambiguous._tag === 'PatchAnchorFailed') {
        assert.strictEqual(ambiguous.find, '\n\n')
        assert.strictEqual(ambiguous.matches, 2)
      }
      const unchanged = yield* readPage(kernel, { page: 'launch/plan' })
      assert.include(unchanged.text, '- one', 'the running edit was not applied either')
      assert.strictEqual(unchanged.text.includes('- ONE'), false, 'a patch is all or nothing')
    }).pipe(Effect.provide(database)),
  )

  it.effect('renames a page without moving its path, and moves it under another page', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan' })
      const risks = yield* createPage(kernel, { space: 'launch', title: 'Risks' })

      const renamed = yield* renamePage(kernel, { page: 'launch/plan', title: 'Launch plan' })
      assert.strictEqual(renamed.page.title, 'Launch plan')
      assert.strictEqual(renamed.page.path, 'launch/plan', 'a rename keeps the address agents already hold')

      const moved = yield* movePage(kernel, { page: 'launch/risks', parent: 'launch/plan' })
      assert.strictEqual(moved.page.path, 'launch/plan/risks')
      assert.strictEqual(moved.page.id, risks.page.id)
      const tree = yield* getSpace(kernel, 'launch')
      assert.deepStrictEqual(
        tree.pages.map(page => page.path),
        ['launch/plan', 'launch/plan/risks'],
      )

      const back = yield* movePage(kernel, { page: 'launch/plan/risks' })
      assert.strictEqual(back.page.path, 'launch/risks', 'moving with no parent puts the page back at the root')
    }).pipe(Effect.provide(database)),
  )
})

describe('spaces: history and restore', () => {
  it.effect('lists every revision newest first and restores an old text as a new revision', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'one\n' })
      yield* TestClock.setTime(2_000)
      yield* appendPage(kernel, { page: 'launch/plan', text: 'two\n' })
      yield* TestClock.setTime(3_000)
      yield* appendPage(kernel, { page: 'launch/plan', text: 'three\n' })

      const history = yield* historyPage(kernel, { page: 'launch/plan' })
      assert.deepStrictEqual(
        history.revisions.map(revision => revision.rev),
        [3, 2, 1],
        'newest first',
      )
      assert.deepStrictEqual(
        history.revisions.map(revision => revision.text),
        ['one\ntwo\nthree\n', 'one\ntwo\n', 'one\n'],
      )
      assert.deepStrictEqual(
        history.revisions.map(revision => revision.kind),
        ['agent', 'agent', 'agent'],
      )
      assert.deepStrictEqual(
        history.revisions.map(revision => revision.at),
        [3_000, 2_000, 1_000],
      )

      const restored = yield* restorePage(kernel, 'launch/plan', 1)
      assert.strictEqual(restored.text, 'one\n')
      assert.strictEqual(restored.rev, 4, 'a restore is a new edit, never a rewrite of the history')
      const after = yield* historyPage(kernel, { page: 'launch/plan' })
      assert.strictEqual(firstOf(after.revisions).kind, 'restore')
      assert.strictEqual(firstOf(after.revisions).text, 'one\n')
      assert.deepStrictEqual(
        after.revisions.map(revision => revision.rev),
        [4, 3, 2, 1],
        'the restored-from revisions stay readable',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps only the newest revisions when maxRevisionsPerPage is reached', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins({ maxRevisionsPerPage: 3 }))
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'v1' })
      yield* appendPage(kernel, { page: 'launch/plan', text: 'v2' })
      yield* appendPage(kernel, { page: 'launch/plan', text: 'v3' })
      yield* appendPage(kernel, { page: 'launch/plan', text: 'v4' })
      yield* appendPage(kernel, { page: 'launch/plan', text: 'v5' })

      const history = yield* historyPage(kernel, { page: 'launch/plan' })
      assert.strictEqual(history.revisions.length, 3)
      assert.deepStrictEqual(
        history.revisions.map(revision => revision.rev),
        [5, 4, 3],
      )
      const gone = yield* Effect.flip(restorePage(kernel, 'launch/plan', 1))
      assert.strictEqual(gone._tag, 'RevisionNotFound')
    }).pipe(Effect.provide(database)),
  )
})

describe('spaces: destructive operations', () => {
  it.effect('refuses a page removal without confirm at the wire boundary, and leaves the page', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'keep me' })

      const refused = yield* Effect.flip(kernel.invokeEncoded('spaces.page.remove', { page: 'launch/plan' }))
      assert.strictEqual(refused._tag, 'InvalidInput', 'the contract requires confirm: true, so a caller cannot delete by accident')

      const still = yield* readPage(kernel, { page: 'launch/plan' })
      assert.strictEqual(still.text, 'keep me')
    }).pipe(Effect.provide(database)),
  )

  it.effect('removes a page and the subtree under it, then the space', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      const plan = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'plan' })
      yield* createPage(kernel, { space: 'launch', parent: 'launch/plan', title: 'Risks', text: 'risks' })

      const removed = yield* removePage(kernel, 'launch/plan')
      assert.strictEqual(removed.removed.path, 'launch/plan')
      assert.strictEqual(removed.pages, 2, 'the subtree goes with the page')
      const gone = yield* Effect.flip(readPage(kernel, { page: 'launch/plan/risks' }))
      assert.strictEqual(gone._tag, 'PageNotFound')
      // The body draft goes with the page: nothing an owned draft can leak into drafts.list.
      const orphan = yield* Effect.flip(kernel.invokeEncoded('drafts.get', { draftId: plan.page.draftId }))
      assert.strictEqual(orphan._tag, 'OperationFailed')

      const spaceRemoved = yield* removeSpace(kernel, 'launch')
      assert.strictEqual(spaceRemoved.removed.slug, 'launch')
      const noSpace = yield* Effect.flip(getSpace(kernel, 'launch'))
      assert.strictEqual(noSpace._tag, 'SpaceNotFound')
    }).pipe(Effect.provide(database)),
  )
})
