import { assert, describe, it } from '@effect/vitest'
import { ContextCards } from '@notrecode/runtime-contracts/context-cards'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesChanges, workspacesCreate, workspacesSnapshot } from '../src/contracts.ts'
import { changesCard } from '../src/ui-metadata.ts'
import { initRepo, services, workspaceKernel } from './harness.ts'

/**
 * `workspaces.changes`: the context column's Changes card (owner round 39). The figures a person reads beside the thread
 * (what the workspace has to land, how many files it changed) come from the real repository, and Land is offered only
 * while there is something to land.
 */
describe('workspaces.changes', () => {
  it.live(
    'counts the revisions to land and the files changed, and offers Land only with something to land',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'c1', project: root })
        const fresh = yield* kernel.invoke(workspacesChanges, { thread: 'c1' })
        assert.deepStrictEqual(
          { ...fresh, branch: null },
          {
            workspace: 'thread-c1',
            base: 'main',
            branch: null,
            ahead: 0,
            files: 0,
            conflicted: false,
          },
        )
        const idle = ContextCards.view({ now: 0, card: changesCard, answer: fresh, threadId: 'c1' })
        assert.deepStrictEqual(
          idle?.actions.map(action => action.id),
          ['graph'],
          'nothing to land or review',
        )
        // Owner 2026-12-17: "To land 0 into main" said nothing; a workspace with nothing to land says it is up to date.
        assert.deepStrictEqual(
          idle?.facts.filter(fact => fact.label !== 'Branch').map(fact => [fact.label, fact.value]),
          [['To land', 'Up to date with main']],
        )

        yield* fs.writeFileString(path.join(workspace.path, 'a.txt'), 'a\n')
        yield* fs.writeFileString(path.join(workspace.path, 'b.txt'), 'b\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 'c1', message: 'two files' })
        const busy = yield* kernel.invoke(workspacesChanges, { thread: 'c1' })
        assert.strictEqual(busy.ahead, 1)
        assert.strictEqual(busy.files, 2)
        const card = ContextCards.view({ now: 0, card: changesCard, answer: busy, threadId: 'c1' })
        assert.deepStrictEqual(
          card?.actions.map(action => [action.id, action.input]),
          [
            ['land', {}],
            ['review', { kind: 'review', params: { threadId: 'c1' } }],
            ['graph', { kind: 'vcs-history', params: { threadId: 'c1' } }],
          ],
        )
        assert.strictEqual(card?.needs, null)
        assert.include(card?.summary ?? '', '1 to land')
        // Owner round 44, one home per fact: where the thread works is the Where card's Folder, so Changes names no workspace
        // (it printed the raw `thread-<id>`), and what lands says where it lands.
        assert.deepStrictEqual(
          card?.facts.filter(fact => fact.label !== 'Branch').map(fact => [fact.label, fact.value]),
          [
            ['To land', '1 revision into main'],
            ['Files', '2 files changed'],
          ],
        )
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
