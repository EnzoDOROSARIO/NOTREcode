import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import {
  workspacesCreate,
  workspacesGet,
  workspacesIntegrate,
  workspacesList,
  workspacesRemove,
  workspacesSnapshot,
  workspacesStatus,
} from '../src/contracts.ts'
import { asThread, initRepo, installationRoot, services, workspaceKernel } from './harness.ts'

describe.concurrent('jj thread workspaces', () => {
  it.live(
    'a thread workspace lives beside the project; snapshot and status report its revision, and workspace.root points at it',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root }).pipe(withInvocation(asThread('t1')))
        assert.strictEqual(workspace.project, root)
        assert.strictEqual(workspace.name, 'thread-t1')
        assert.strictEqual(workspace.base, 'main')
        assert.strictEqual(workspace.path, path.join(path.dirname(root), `${path.basename(root)}-threads`, 'thread-t1'))
        assert.isTrue(yield* fs.exists(workspace.path))

        yield* fs.writeFileString(path.join(workspace.path, 'work.txt'), 'thread work\n')
        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'thread work' }).pipe(withInvocation(asThread('t1')))
        assert.strictEqual(snapshot.description, 'thread work')

        const status = yield* kernel.invoke(workspacesStatus, { thread: 't1' })
        assert.deepInclude(
          status.revisions.find(revision => revision.changeId === snapshot.changeId),
          {
            description: 'thread work',
            empty: false,
            conflicted: false,
          },
        )
        assert.match(status.status, /Working copy/u)

        assert.deepStrictEqual(yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation(asThread('t1'))), { root: workspace.path })
        assert.deepStrictEqual(yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation(asThread('t2'))), { root: installationRoot })
        assert.strictEqual((yield* kernel.invoke(workspacesGet, { thread: 't1' })).path, workspace.path)
        assert.deepStrictEqual(
          (yield* kernel.invoke(workspacesList, { project: root })).map(entry => entry.thread),
          ['t1'],
        )
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'integrate rebases the workspace onto main, advances main and is up to date afterwards',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        yield* fs.writeFileString(path.join(workspace.path, 'work.txt'), 'thread work\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'thread work' })

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.isFalse(integrated.upToDate)
        assert.lengthOf(integrated.conflicts, 0)
        assert.isTrue(integrated.baseAdvanced)
        assert.isNull(integrated.note)
        const head = integrated.revisions.at(0)?.changeId
        assert.isString(head)
        assert.strictEqual(yield* jj.changeId('main', { cwd: root }), head)

        const again = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.isTrue(again.upToDate)
        assert.isFalse(again.baseAdvanced)
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a conflicting change is reported and leaves main alone; remove needs confirm and refuses unintegrated work',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        yield* fs.writeFileString(path.join(workspace.path, 'README.md'), 'thread\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'thread edit' })

        // main moves ahead with its own edit to the same file, so the rebase cannot be clean.
        yield* fs.writeFileString(path.join(root, 'README.md'), 'main\n')
        yield* jj.text(['describe', '-m', 'main edit'], { cwd: root })
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        const mainChangeId = yield* jj.changeId('main', { cwd: root })
        yield* jj.text(['new'], { cwd: root })

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.isAtLeast(integrated.conflicts.length, 1)
        assert.isFalse(integrated.baseAdvanced)
        assert.isNotNull(integrated.note)
        assert.strictEqual(yield* jj.changeId('main', { cwd: root }), mainChangeId)

        assert.strictEqual((yield* Effect.flip(kernel.invoke(workspacesRemove, { thread: 't1', confirm: false })))._tag, 'WorkspaceRemoveNotConfirmed')
        const blocked = yield* Effect.flip(kernel.invoke(workspacesRemove, { thread: 't1', confirm: true }))
        assert.strictEqual(blocked._tag, 'WorkspaceHasChanges')
        if (blocked._tag === 'WorkspaceHasChanges') assert.isTrue(blocked.changed.some(line => line.includes('thread edit')))
        assert.isTrue(yield* fs.exists(workspace.path))

        const removed = yield* kernel.invoke(workspacesRemove, { thread: 't1', confirm: true, force: true })
        assert.strictEqual(removed.path, workspace.path)
        assert.isFalse(yield* fs.exists(workspace.path))
        assert.strictEqual((yield* Effect.flip(kernel.invoke(workspacesGet, { thread: 't1' })))._tag, 'WorkspaceNotFound')
      }).pipe(Effect.provide(services)),
    45_000,
  )
})
