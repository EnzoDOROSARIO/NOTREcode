import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'

import { Effect } from 'effect'
import { createPage, createSpace, database, getSpace, readPage, writePage } from './harness.ts'
import { spacesPlugin } from '../src/index.ts'

/**
 * A page body is a drafts document, so an installation with spaces but without drafts can still browse the tree and fails
 * every body operation with the command that enables the missing plugin. Nothing is written when it refuses.
 */
describe('spaces: the drafts dependency', () => {
  it.effect('reads the tree without drafts and refuses a body operation with the enabling command', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([spacesPlugin])
      // The tree lives in spaces' own tables, so it works without drafts.
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      assert.strictEqual((yield* getSpace(kernel, 'launch')).pages.length, 0)

      const refused = yield* Effect.flip(createPage(kernel, { space: 'launch', title: 'Plan', text: 'body' }))
      assert.strictEqual(refused._tag, 'SpacesDependencyMissing')
      if (refused._tag === 'SpacesDependencyMissing') {
        assert.strictEqual(refused.plugin, 'drafts')
        assert.include(refused.hint, 'plugins enable drafts', 'the hint names the command, not a JSON file')
      }

      // Failed closed: no page row and no draft reference were written.
      assert.strictEqual((yield* getSpace(kernel, 'launch')).pages.length, 0)
      // The body operations all refuse the same way, including a read of a page that does not exist: no body, no read.
      const missing = yield* Effect.flip(readPage(kernel, { page: 'launch/plan' }))
      assert.strictEqual(missing._tag, 'SpacesDependencyMissing')
      const write = yield* Effect.flip(writePage(kernel, { page: 'launch/plan', text: 'x', baseVersion: 0 }))
      assert.strictEqual(write._tag, 'SpacesDependencyMissing')
    }).pipe(Effect.provide(database)),
  )
})
