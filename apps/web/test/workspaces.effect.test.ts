// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Revision, Workspace } from '@maocode/workspace-jj/contracts'
import { Effect } from 'effect'
import { Integrate, LoadDiff, LoadWorkspaces, Remove, WorkspacesMessage, WorkspacesNoDeps } from '../src/web/views/islands/workspaces-component.ts'

/**
 * The Workspaces panel (`plans/ui-parity.md` W1): its empty state, its failure alert, one row per recorded workspace
 * with the status `workspaces.status` reported, the patch `workspaces.diff` shows, and both writes behind a
 * confirmation — nothing is integrated or removed on the first click.
 */

const workspace = (thread: string, options?: { readonly base?: string }): Workspace => ({
  thread,
  project: '/p/maocode',
  name: `thread-${thread}`,
  path: `/p/maocode-threads/thread-${thread}`,
  base: options?.base ?? 'main@origin',
  vcs: 'jj',
  createdAt: 1_700_000_000_000,
  repos: [],
})

const revision = (changeId: string, description: string, conflicted = false): Revision => ({
  changeId,
  commitId: `${changeId}abcdef`,
  description,
  conflicted,
  empty: false,
})

const row = (thread: string, status: string, revisions: ReadonlyArray<Revision> = []) => ({
  workspace: workspace(thread),
  status,
  revisions: [...revisions],
})

const inRow = (thread: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-workspace', thread), locator)

const button = (name: string) => HtmlLocator.role('button', { name })

describe('Workspaces on Effect UI', () => {
  it.effect('scene: with no workspace recorded it says how one is made', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.expectExact(LoadWorkspaces)
        .resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [] }))
        .expect(Locator.text('No thread workspace yet'))
        .toExist()
    }),
  )

  it.effect('scene: a failed read shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Failed({ message: 'Disconnected: retry' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disconnected: retry')
        // A failed read knows nothing about the list: no empty state claims there is no workspace.
        .expect(Locator.text('No thread workspace yet'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a row names its base, its path and its state, and Diff reads the patch', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', 'M apps/web/src/web/main.ts', [revision('k1', 'Work in progress')])] }))
        .expect(inRow('t1', Locator.text('jj · base main@origin')))
        .toExist()
        .expect(inRow('t1', Locator.text('/p/maocode-threads/thread-t1')))
        .toExist()
        .expect(inRow('t1', Locator.text('M apps/web/src/web/main.ts')))
        .toExist()
        .expect(inRow('t1', Locator.text('1 revision(s) above main@origin.')))
        .toExist()
        .click(inRow('t1', button('Diff')))
        .expectExact(LoadDiff.make({ thread: 't1' }))
        .resolve(LoadDiff, WorkspacesMessage.LoadedDiff({ thread: 't1', patch: 'diff --git a/a b/a', truncated: false }))
        .expect(Locator.attr('data-diff'))
        .toHaveText('diff --git a/a b/a')
    }),
  )

  it.effect('scene: an empty patch says nothing changed instead of drawing an empty block', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
        .click(inRow('t1', button('Diff')))
        .resolve(LoadDiff, WorkspacesMessage.LoadedDiff({ thread: 't1', patch: '  ', truncated: false }))
        .expect(Locator.text('No change against the base.'))
        .toExist()
        .expect(Locator.attr('data-diff'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Integrate asks first, then rebases and reads the list again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
        .click(inRow('t1', button('Integrate')))
        .expect(Locator.attr('data-confirm', 'integrate'))
        .toExist()
        .click(Locator.attr('data-action', 'confirm'))
        .expectExact(Integrate.make({ thread: 't1' }))
        .resolve(
          Integrate,
          WorkspacesMessage.Integrated({
            thread: 't1',
            base: 'main@origin',
            revisions: [revision('k1', 'One'), revision('k2', 'Two')],
            conflicts: [],
            baseAdvanced: true,
            upToDate: false,
            note: null,
          }),
        )
        .expect(Locator.text('Integrated 2 revision(s) into main@origin.'))
        .toExist()
        .expectExact(LoadWorkspaces)
        .resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [] }))
    }),
  )

  it.effect('scene: a conflicting integrate says how many revisions need resolving, as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
        .click(inRow('t1', button('Integrate')))
        .click(Locator.attr('data-action', 'confirm'))
        .resolve(
          Integrate,
          WorkspacesMessage.Integrated({
            thread: 't1',
            base: 'main@origin',
            revisions: [revision('k1', 'One', true)],
            conflicts: [revision('k1', 'One', true)],
            baseAdvanced: false,
            upToDate: false,
            note: null,
          }),
        )
        .expect(HtmlLocator.role('alert'))
        .toHaveText('1 conflicted revision(s) against main@origin: resolve them in the workspace, then Integrate again.')
        .resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [] }))
    }),
  )

  it.effect('scene: Remove asks first, Cancel keeps the workspace, and a confirmation removes it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
        .click(inRow('t1', button('Remove')))
        .expect(Locator.attr('data-confirm', 'remove'))
        .toExist()
        .click(Locator.attr('data-action', 'cancel'))
        .expect(Locator.attr('data-confirm', 'remove'))
        .toBeAbsent()
        .click(inRow('t1', button('Remove')))
        .click(Locator.attr('data-action', 'confirm'))
        .expectExact(Remove.make({ thread: 't1' }))
        .resolve(Remove, WorkspacesMessage.Removed({ thread: 't1', name: 'thread-t1', path: '/p/maocode-threads/thread-t1' }))
        .expect(Locator.text('Removed thread-t1 (/p/maocode-threads/thread-t1).'))
        .toExist()
        .resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [] }))
    }),
  )

  it.effect('scene: a failed write keeps the list and shows its hint as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
        .click(inRow('t1', button('Remove')))
        .click(Locator.attr('data-action', 'confirm'))
        .resolve(
          Remove,
          WorkspacesMessage.Failed({
            message: 'WorkspaceHasChanges: thread t1 still holds changes — integrate or discard them first',
          }),
        )
        .expect(HtmlLocator.role('alert'))
        .toHaveText('WorkspaceHasChanges: thread t1 still holds changes — integrate or discard them first')
        .expect(inRow('t1', button('Diff')))
        .toExist()
    }),
  )

  it.effect('scene: Diff under a workspace without a revision reads its status and says there is nothing above', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', ''), row('t2', '')] }))
        .click(inRow('t2', button('Diff')))
        .expectExact(LoadDiff.make({ thread: 't2' }))
        .resolve(LoadDiff, WorkspacesMessage.LoadedDiff({ thread: 't2', patch: '', truncated: false }))
        .expect(inRow('t2', Locator.text('No change against the base.')))
        .toExist()
        .expect(inRow('t1', Locator.text('No change against the base.')))
        .toBeAbsent()
    }),
  )

  it.effect('story: the write state is the Model, not the DOM: busy follows the write', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
      s.send(WorkspacesMessage.ClickedIntegrate({ thread: 't1', base: 'main@origin' }))
      assert.deepStrictEqual(s.model.pending, { action: 'integrate', thread: 't1', what: 'main@origin' })
      s.send(WorkspacesMessage.Confirmed())
      assert.strictEqual(s.model.busy, true)
      assert.strictEqual(s.model.pending, null)
      s.resolve(
        Integrate,
        WorkspacesMessage.Integrated({
          thread: 't1',
          base: 'main@origin',
          revisions: [],
          conflicts: [],
          baseAdvanced: false,
          upToDate: true,
          note: null,
        }),
      ).resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [] }))
    }),
  )
})
