// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Revision, Workspace } from '../src/contracts.ts'
import { Effect } from 'effect'
import { AskConfirm, Integrate, LoadDiff, LoadWorkspaces, Remove, WorkspacesMessage, WorkspacesNoDeps } from '../src/ui/workspaces.ts'

/**
 * The Workspaces panel (`plans/ui-parity.md` W1): its empty state, its failure alert, one row per recorded workspace
 * with the status `workspaces.status` reported, the patch `workspaces.diff` shows, and both writes behind a
 * confirmation — nothing is integrated or removed on the first click.
 */

const workspace = (thread: string, options?: { readonly base?: string; readonly name?: string; readonly path?: string }): Workspace => ({
  thread,
  project: '/p/maocode',
  name: options?.name ?? `thread-${thread}`,
  path: options?.path ?? `/p/maocode-threads/thread-${thread}`,
  base: options?.base ?? 'main@origin',
  vcs: 'jj',
  createdAt: 1_700_000_000_000,
  repos: [],
})

const revision = (changeId: string, description: string, conflicted = false, empty = false): Revision => ({
  changeId,
  commitId: `${changeId}abcdef`,
  description,
  conflicted,
  empty,
})

const row = (thread: string, status: string, revisions: ReadonlyArray<Revision> = [], options?: { readonly name?: string; readonly path?: string }) => ({
  workspace: workspace(thread, options),
  status,
  revisions: [...revisions],
})

const inRow = (thread: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-workspace', thread), locator)

const button = (name: string) => HtmlLocator.role('button', { name })

/** The row's `⋯` control: the one overflow, where the destructive action lives. */
const menu = (thread: string) => inRow(thread, Locator.attr('data-action', 'menu'))

/** Remove, the menu's last item: a row never draws it outside the menu. */
const removeItem = (thread: string) => inRow(thread, Locator.attr('data-action', 'remove'))

describe('Workspaces on Effect UI', () => {
  it.effect('scene: with no workspace recorded it says how one is made', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.expectExact(LoadWorkspaces)
        // Owner round 9: before the first read answers, the panel says it is reading, never that there is none.
        .expect(Locator.text('No thread workspace yet'))
        .toBeAbsent()
        .expect(Locator.text('Reading the workspaces…'))
        .toExist()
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
        .expect(inRow('t1', Locator.text('jj · base main@origin · 1 revision above')))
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
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '', [revision('k1', 'One'), revision('k2', 'Two')])] }))
        .click(inRow('t1', button('Integrate')))
        .resolve(AskConfirm, WorkspacesMessage.Confirmed())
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
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '', [revision('k1', 'One', true)])] }))
        .click(inRow('t1', button('Integrate')))
        .resolve(AskConfirm, WorkspacesMessage.Confirmed())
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
        .click(menu('t1'))
        .click(removeItem('t1'))
        .resolve(AskConfirm, WorkspacesMessage.Cancelled())
        .expectNone()
        .click(menu('t1'))
        .click(removeItem('t1'))
        .resolve(AskConfirm, WorkspacesMessage.Confirmed())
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
        .click(menu('t1'))
        .click(removeItem('t1'))
        .resolve(AskConfirm, WorkspacesMessage.Confirmed())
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

  it.effect('scene: a row is named by its workspace, and folds its path and state under Details', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', 'Working copy changes:\nM panel.txt', [revision('k1', 'One')])] }))
        .expect(inRow('t1', Locator.text('thread-t1', { exact: true })))
        .toExist()
        .expect(inRow('t1', Locator.text('jj · base main@origin · 1 revision above')))
        .toExist()
        // The path and the state are one fold away: the row's head stays a name, a base and a count.
        .expect(inRow('t1', Locator.attr('data-details', 'false')))
        .toExist()
        .click(inRow('t1', Locator.attr('data-action', 'details')))
        .expect(inRow('t1', Locator.inside(Locator.attr('data-details', 'true'), Locator.text('/p/maocode-threads/thread-t1'))))
        .toExist()
        .expect(inRow('t1', Locator.inside(Locator.attr('data-details', 'true'), Locator.text('M panel.txt'))))
        .toExist()
    }),
  )

  it.effect('scene: a workspace named blank falls back to its directory name', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(
        LoadWorkspaces,
        WorkspacesMessage.Loaded({ rows: [row('t1', '', [revision('k1', 'One')], { name: '', path: '/p/maocode-threads/thread-t1' })] }),
      )
        .expect(inRow('t1', Locator.text('thread-t1', { exact: true })))
        .toExist()
    }),
  )

  it.effect('scene: only a workspace holding a revision above its base carries the filled Integrate', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      // The empty revision is the fresh working copy a clean workspace always has: a placeholder, not work to integrate.
      s.resolve(
        LoadWorkspaces,
        WorkspacesMessage.Loaded({
          rows: [row('t1', 'M panel.txt', [revision('k1', 'One')]), row('t2', '', [revision('k0', 'Working copy', false, true)])],
        }),
      )
        .expect(inRow('t1', Locator.attr('data-action', 'integrate')))
        .toHaveCount(1)
        .expect(inRow('t1', Locator.attr('data-primary', 'true')))
        .toHaveCount(1)
        .expect(inRow('t2', Locator.attr('data-primary', 'true')))
        .toBeAbsent()
        // It stays reachable, quiet: the operation's own answer to a clean workspace is still the row's to show.
        .expect(inRow('t2', Locator.attr('data-action', 'integrate')))
        .toExist()
        .expect(inRow('t2', Locator.text('nothing above base')))
        .toExist()
    }),
  )

  it.effect('scene: Cancel writes nothing, and one confirmation advances only the chosen workspace', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(
        LoadWorkspaces,
        WorkspacesMessage.Loaded({ rows: [row('t1', 'M one.txt', [revision('k1', 'One')]), row('t2', 'M two.txt', [revision('k2', 'Two')])] }),
      )
        .click(inRow('t2', button('Integrate')))
        .resolve(AskConfirm, WorkspacesMessage.Cancelled())
        .expectNone()
        .expectNone()
        .click(inRow('t2', button('Integrate')))
        .resolve(AskConfirm, WorkspacesMessage.Confirmed())
        // One write, for the row the user confirmed: the other workspace is not touched.
        .expectExact(Integrate.make({ thread: 't2' }))
        .resolve(
          Integrate,
          WorkspacesMessage.Integrated({
            thread: 't2',
            base: 'main@origin',
            revisions: [revision('k2', 'Two')],
            conflicts: [],
            baseAdvanced: true,
            upToDate: false,
            note: null,
          }),
        )
        // The list is read again, and the untouched workspace still says what it holds.
        .resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', 'M one.txt', [revision('k1', 'One')]), row('t2', '', [revision('k2', 'Two')])] }))
        .expect(inRow('t1', Locator.text('1 revision above')))
        .toExist()
        .expect(inRow('t1', Locator.text('M one.txt')))
        .toExist()
    }),
  )

  it.effect('scene: Remove sits under the row menu, never in the row itself', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '', [revision('k1', 'One')])] }))
        .expect(removeItem('t1'))
        .toBeAbsent()
        .click(menu('t1'))
        .expect(inRow('t1', HtmlLocator.role('menuitem')))
        .toHaveCount(1)
        .expect(removeItem('t1'))
        .toHaveText('Remove')
    }),
  )

  it.effect('story: the write state is the Model, not the DOM: busy follows the write', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(WorkspacesNoDeps, {})
      s.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
      s.send(WorkspacesMessage.ClickedIntegrate({ thread: 't1', base: 'main@origin' }))
      assert.deepStrictEqual(s.model.pending, { action: 'integrate', thread: 't1', what: 'main@origin' })
      s.resolve(AskConfirm, WorkspacesMessage.Confirmed())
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

  // Writing-plugins rule 7: two Workspaces panels (two windows) keep their own open diff.
  it.effect('two panels keep their own state: a diff open in one leaves the other closed', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(WorkspacesNoDeps, {})
      const second = yield* HtmlScene.make(WorkspacesNoDeps, {})
      first.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
      second.resolve(LoadWorkspaces, WorkspacesMessage.Loaded({ rows: [row('t1', '')] }))
      first
        .click(inRow('t1', button('Diff')))
        .resolve(LoadDiff, WorkspacesMessage.LoadedDiff({ thread: 't1', patch: 'diff --git a/a b/a', truncated: false }))
        .expect(Locator.attr('data-diff'))
        .toExist()
      second.expect(Locator.attr('data-diff')).toBeAbsent()
    }),
  )
})
