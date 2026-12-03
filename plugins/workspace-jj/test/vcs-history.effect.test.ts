import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { vcsHistoryPanel } from '../src/ui-metadata.ts'
import VcsHistoryIsland, {
  LoadLog,
  LoadRoots,
  AskAbandon,
  ReachEnd,
  ReadPatch,
  RunRewrite,
  ReadFocus,
  RunWrite,
  ShowRevision,
  VcsHistoryEvents,
  VcsHistoryMessage,
  VcsHistoryNoDeps,
  relativeAge,
} from '../src/ui/vcs-history.ts'
import { dragTypes } from '../src/ui/revision-rows.ts'
import type { VcsKind, VcsLandmark, VcsRevision } from '../src/vcs-contracts.ts'
import { layoutGraph } from '../src/vcs-graph.ts'

/**
 * The History panel on Effect UI, against a log laid out by the plugin's own graph layout: the rows draw what `vcs.log`
 * returns (lanes, workspace and bookmark badges, muted empty revisions, ages), the landmark chips select and scroll to
 * their revision and read it with `vcs.show`, every toolbar button is an operation (Push only after a confirmation), a
 * git repository disables Undo with its reason, a failed read names its next step, and two panels keep their own state.
 */

const root = '/work/app'
/** The moment the log was read: ages are measured from it, so they never depend on the clock running the test. */
const now = 1_800_000_000_000
const minute = 60_000

type Unplaced = Omit<VcsRevision, 'graph'>

const revision = (fields: Partial<Unplaced> & Pick<Unplaced, 'changeId' | 'commitId' | 'parents'>): Unplaced => ({
  shortId: fields.changeId.slice(0, 4),
  description: '',
  empty: false,
  author: 'Ada',
  timestamp: now - minute,
  bookmarks: [],
  tags: [],
  workspaces: [],
  workingCopy: false,
  conflict: false,
  immutable: false,
  ...fields,
})

/** main ← a and main ← b, merged; this checkout's working copy on the merge; another workspace's on main. */
const unplaced: ReadonlyArray<Unplaced> = [
  revision({ changeId: 'wwwwwwww', commitId: 'c-wc', parents: ['c-merge'], workspaces: ['default'], workingCopy: true, empty: true, timestamp: now - minute }),
  revision({
    changeId: 'oooooooo',
    commitId: 'c-other',
    parents: ['c-main'],
    workspaces: ['web-ux'],
    empty: true,
    description: 'wip',
    timestamp: now - 5 * minute,
  }),
  revision({ changeId: 'mmmmmmmm', commitId: 'c-merge', parents: ['c-a', 'c-b'], description: 'merge a and b', timestamp: now - 120 * minute }),
  revision({
    changeId: 'aaaaaaaa',
    commitId: 'c-a',
    parents: ['c-main'],
    description: 'feat: a',
    bookmarks: [
      { name: 'feat-a', remote: null },
      { name: 'feat-a', remote: 'origin' },
    ],
    timestamp: now - 24 * 60 * minute,
  }),
  revision({ changeId: 'bbbbbbbb', commitId: 'c-b', parents: ['c-main'], description: 'fix: b', conflict: true, timestamp: now - 3 * 24 * 60 * minute }),
  revision({
    changeId: 'kkkkkkkk',
    commitId: 'c-main',
    parents: ['c-root'],
    description: 'base',
    bookmarks: [
      { name: 'main', remote: null },
      { name: 'main', remote: 'origin' },
    ],
    immutable: true,
    timestamp: now - 40 * 24 * 60 * minute,
  }),
]

/** The log as `vcs.log` answers it: the same layout the operation runs, so the rows carry real lanes. */
const logOf = (vcs: VcsKind, landmarks: ReadonlyArray<VcsLandmark> = defaultLandmarks) => {
  const byCommit = new Map(unplaced.map(entry => [entry.commitId, entry]))
  const rows = layoutGraph(
    unplaced.map(entry => ({
      commitId: entry.commitId,
      parents: entry.parents,
      bookmarks: entry.bookmarks.flatMap(ref => (ref.remote === null ? [ref.name] : [])),
    })),
  )
  return {
    root,
    vcs,
    revset: 'trunk()..(@ | working_copies())',
    truncated: false,
    landmarks: [...landmarks],
    revisions: rows.flatMap(row => {
      const entry = byCommit.get(row.commitId)
      return entry === undefined ? [] : [{ ...entry, graph: row.graph }]
    }),
  }
}

const defaultLandmarks: ReadonlyArray<VcsLandmark> = [
  { id: 'current', label: 'Current', changeId: 'wwwwwwww' },
  { id: 'trunk-remote', label: 'main@origin', changeId: null },
  { id: 'trunk', label: 'main', changeId: 'kkkkkkkk' },
  { id: 'default', label: 'Default', changeId: 'wwwwwwww' },
]

/** The panel as it opens: its two reads resolved, so each scene drives only the interaction it is about. */
const opened = (vcs: VcsKind = 'jj') =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(VcsHistoryNoDeps, {})
    s.expectExact(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }), LoadRoots.make(), ReadFocus.make())
    return s
      .resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf(vcs), now }))
      .emitted(VcsHistoryEvents.TitleChanged({ title: vcs === 'jj' ? 'Jujutsu' : 'Git' }))
      .resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [{ root: '/work/app-threads/thread-1', label: 'thread-1' }] }))
      .resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: '' }))
  })

const row = (changeId: string) => Locator.attr('data-vcs-revision', changeId)

describe('History panel', () => {
  it('the workspace plugin contributes the panel kind, drawn by its own island, with a rail tab', () => {
    assert.deepStrictEqual(
      [vcsHistoryPanel.id, vcsHistoryPanel.title, vcsHistoryPanel.multiple, vcsHistoryPanel.rail, vcsHistoryPanel.source.module],
      ['vcs-history', 'Version control', true, true, '@maocode/workspace-jj/ui/vcs-history'],
    )
    assert.isDefined(VcsHistoryIsland.component)
    assert.strictEqual(VcsHistoryIsland.events, VcsHistoryEvents)
    assert.deepStrictEqual(Object.keys(VcsHistoryIsland.urlParams?.fields ?? {}), ['threadId', 'revision'])
  })

  it('ages read as DSH writes them', () => {
    assert.deepStrictEqual(
      [0, 59, 60, 59 * 60, 60 * 60, 23 * 3600, 24 * 3600, 29 * 86_400, 40 * 86_400, 400 * 86_400].map(seconds => relativeAge(now, now - seconds * 1000)),
      ['now', 'now', '1m', '59m', '1h', '23h', '1d', '29d', '1mo', '1y'],
    )
  })
})

describe('History panel on Effect UI', () => {
  it.effect('scene: every revision is a row with its lanes, badges, a muted empty description and its age', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-vcs-title')).toHaveText('Jujutsu')
      s.expect(Locator.attr('data-vcs-rows', '6')).toExist()
      s.expect(Locator.attr('data-vcs-revision')).toHaveCount(6)
      // The working copy: its workspace pill, a muted "wip · No changes", the age from when the log was read.
      s.expect(Locator.attr('data-working-copy', 'true')).toHaveAttribute('data-empty', 'true')
      s.expect(Locator.attr('data-workspace', 'default')).toHaveText('default')
      s.expect(Locator.attr('data-workspace', 'web-ux')).toHaveText('web-ux')
      s.expect(Locator.inside(row('wwwwwwww'), Locator.attr('data-description'))).toHaveText('wip · No changes')
      s.expect(Locator.inside(row('wwwwwwww'), Locator.attr('data-age'))).toHaveText('1m')
      // Bookmarks: the local one boxed, the remote one dashed with its remote.
      s.expect(Locator.attr('data-bookmark', 'main')).toHaveText('main')
      s.expect(Locator.attr('data-bookmark', 'main@origin')).toHaveAttribute('data-remote', 'origin')
      s.expect(Locator.attr('data-bookmark', 'feat-a@origin')).toExist()
      // The lanes: the trunk in lane 0, the merge's two sides in two lanes.
      s.expect(Locator.attr('data-graph-lane')).toHaveCount(6)
      s.check(() => {
        const merge = logOf('jj').revisions.find(entry => entry.changeId === 'mmmmmmmm')
        assert.strictEqual(merge?.graph.outgoing.length, 2)
      })
      s.expect(Locator.inside(row('kkkkkkkk'), Locator.attr('data-age'))).toHaveText('1mo')
      // A landmark the log does not hold is a disabled chip, never a guess.
      s.expect(Locator.attr('data-vcs-landmark', 'trunk-remote')).toBeDisabled()
      s.expect(Locator.attr('data-vcs-landmark', 'compare')).toBeDisabled()
    }),
  )

  it.effect('scene: a landmark selects its revision, scrolls to it and reads its description and files', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-vcs-landmark', 'trunk'))
      s.expectHas(ShowRevision.make({ root, changeId: 'kkkkkkkk' }))
      s.resolve(HtmlCommand.ScrollIntoView, { found: true })
      s.expect(Locator.attr('aria-selected', 'true')).toHaveCount(1)
      s.resolve(
        ShowRevision,
        VcsHistoryMessage.Shown({
          detail: {
            changeId: 'kkkkkkkk',
            description: 'base\n\nThe first revision.',
            files: [
              { path: 'src/a.ts', status: 'added', additions: 12, deletions: 0 },
              { path: 'README.md', status: 'modified', additions: 3, deletions: 1 },
            ],
          },
        }),
      )
      s.expect(Locator.attr('data-vcs-detail', 'kkkkkkkk')).toExist()
      s.expect(Locator.attr('data-vcs-description')).toHaveText(/The first revision/)
      s.expect(Locator.attr('data-vcs-files', '2')).toExist()
      s.expect(Locator.attr('data-vcs-file', 'src/a.ts')).toHaveText('Aa.tssrc+12 -0')
      // DSH's lazy diff: a file row reads its own patch only once opened, and draws its lines.
      s.expect(Locator.attr('data-vcs-patch')).toBeAbsent()
      s.click(Locator.inside(Locator.attr('data-vcs-file', 'src/a.ts'), Locator.attr('aria-expanded', 'false')))
      s.expectExact(ReadPatch.make({ root, changeId: 'kkkkkkkk', path: 'src/a.ts' }))
      s.resolve(
        ReadPatch,
        VcsHistoryMessage.Patched({
          changeId: 'kkkkkkkk',
          path: 'src/a.ts',
          patch: 'diff --git a/src/a.ts b/src/a.ts\n@@ -0,0 +1 @@\n+export const a = 1',
          truncated: false,
        }),
      )
      s.expect(Locator.attr('data-vcs-patch', 'Patch of src/a.ts')).toHaveText(/export const a = 1/)
      s.expect(Locator.attr('data-line', 'add')).toHaveCount(1)
      // The tree view puts each file under its folder; Full diff reads the whole revision.
      s.click(Locator.attr('data-vcs-files-view', 'tree'))
      s.expect(Locator.attr('data-vcs-folder', 'src')).toExist()
      s.click(Locator.attr('data-vcs-action', 'full-diff'))
      s.expectExact(ReadPatch.make({ root, changeId: 'kkkkkkkk', path: '' }))
      s.resolve(ReadPatch, VcsHistoryMessage.PatchFailed({ changeId: 'kkkkkkkk', path: '', problem: { message: 'jj exited 1', hint: '' } }))
      s.expect(Locator.inside(Locator.attr('data-vcs-patch-fold'), Locator.attr('role', 'alert'))).toHaveText('jj exited 1')
      // A second click on the selected row closes its details.
      s.click(Locator.inside(row('kkkkkkkk'), Locator.attr('role', 'option')))
      s.expect(Locator.attr('data-vcs-detail')).toBeAbsent()
    }),
  )

  it.effect('scene: Push asks before anything leaves the machine; Fetch runs at once; both read the log again', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-vcs-action', 'push'))
      s.expect(Locator.attr('data-vcs-confirm', 'push')).toHaveText(/Everyone with access to the remote/)
      s.expectNone()
      s.click(Locator.attr('data-vcs-action', 'confirm-push'))
      s.expectExact(RunWrite.make({ write: 'push', root }))
      s.expect(Locator.attr('data-vcs-confirm')).toBeAbsent()
      s.resolve(RunWrite, VcsHistoryMessage.Wrote({ write: 'push', output: 'Changes to push to origin:\n  bookmark: main' }))
      s.expect(Locator.attr('data-vcs-notice')).toHaveText(/bookmark: main/)
      s.expectExact(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      // Cancel leaves the confirmation without sending anything.
      s.click(Locator.attr('data-vcs-action', 'push'))
      s.click(Locator.attr('data-vcs-action', 'cancel-push'))
      s.expectNone()
      s.click(Locator.attr('data-vcs-action', 'fetch'))
      s.expectExact(RunWrite.make({ write: 'fetch', root }))
      s.resolve(RunWrite, VcsHistoryMessage.Wrote({ write: 'fetch', output: '' }))
      s.expect(Locator.attr('data-vcs-notice')).toHaveText('Fetch done')
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
    }),
  )

  it.effect('scene: empty revisions are hidden by default, the toggle shows them, and the list end reads one page more', () =>
    Effect.gen(function* () {
      const s = yield* opened('jj')
      // Owner round 8: hidden by default (the operation keeps the current one), shown on request.
      s.expect(Locator.attr('data-vcs-action', 'empty')).toHaveAttribute('aria-pressed', 'true')
      s.click(Locator.attr('data-vcs-action', 'empty'))
      s.expectExact(LoadLog.make({ root: null, revset: '', hideEmpty: false, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: { ...logOf('jj'), truncated: true }, now }))
      s.expect(Locator.attr('data-vcs-action', 'empty')).toHaveAttribute('aria-pressed', 'false')
      // A cut-short view ends on a sentinel: its coming into view reads the next page, once until it answers.
      s.expect(Locator.attr('data-vcs-more')).toExist()
      s.mounted(ReachEnd, undefined)
      s.expectExact(LoadLog.make({ root: null, revset: '', hideEmpty: false, limit: 400 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.expect(Locator.attr('data-vcs-more')).toBeAbsent()
    }),
  )

  it.effect('story: the list end reads one page more, once until it answers, and stops when the view is whole', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(VcsHistoryNoDeps, {})
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: { ...logOf('jj'), truncated: true }, now }))
        .emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
        .resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
        .resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: '' }))
      s.send(VcsHistoryMessage.ReachedEnd()).expectHas(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 400 }))
      assert.isTrue(s.model.loading, 'a second sighting waits for this page')
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.send(VcsHistoryMessage.ReachedEnd())
      assert.strictEqual(s.model.limit, 400, 'a whole view reads nothing more')
    }),
  )

  it.effect('story: a right click opens the row menu at the pointer; Describe… edits under the row and saves through vcs.describe', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(VcsHistoryNoDeps, {})
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
        .emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
        .resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
        .resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: '' }))
      s.send(VcsHistoryMessage.OpenedRowMenu({ changeId: 'mmmmmmmm', x: 200, y: 120 }))
      assert.deepStrictEqual(s.model.rowMenu, { changeId: 'mmmmmmmm', x: 200, y: 120 })
      s.send(VcsHistoryMessage.PickedRowAction({ action: 'describe' }))
      assert.isNull(s.model.rowMenu)
      assert.deepStrictEqual(s.model.draft, { kind: 'describe', changeId: 'mmmmmmmm', text: 'merge a and b' })
      s.send(VcsHistoryMessage.TypedDraft({ text: 'merge: a and b, described' }))
        .send(VcsHistoryMessage.SubmittedDraft())
        .expectExact(RunRewrite.make({ root, rewrite: { _tag: 'Describe', revision: 'mmmmmmmm', message: 'merge: a and b, described' } }))
      s.resolve(RunRewrite, VcsHistoryMessage.Rewrote({ output: 'Working copy now at: mmmmmmmm' })).expectExact(
        LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }),
      )
      assert.strictEqual(s.model.notice, 'Working copy now at: mmmmmmmm')
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      // The trunk is immutable: the writes that would rewrite it are off.
      s.send(VcsHistoryMessage.OpenedRowMenu({ changeId: 'kkkkkkkk', x: 0, y: 0 }))
      s.send(VcsHistoryMessage.PickedRowAction({ action: 'bookmark' }))
      assert.deepStrictEqual(s.model.draft, { kind: 'bookmark', changeId: 'kkkkkkkk', text: '' })
      s.send(VcsHistoryMessage.SubmittedDraft())
      assert.strictEqual(s.model.notice, 'Name the bookmark first.')
    }),
  )

  it.effect('story: Rebase branch onto… takes the next row pressed; Abandon… asks the page dialog first', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(VcsHistoryNoDeps, {})
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
        .emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
        .resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
        .resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: '' }))
      s.send(VcsHistoryMessage.OpenedRowMenu({ changeId: 'aaaaaaaa', x: 0, y: 0 })).send(VcsHistoryMessage.PickedRowAction({ action: 'rebase' }))
      assert.strictEqual(s.model.picking, 'aaaaaaaa')
      s.send(VcsHistoryMessage.ClickedRow({ changeId: 'bbbbbbbb' })).expectExact(
        RunRewrite.make({ root, rewrite: { _tag: 'Rebase', revision: 'aaaaaaaa', onto: 'bbbbbbbb', what: 'branch' } }),
      )
      assert.isNull(s.model.picking)
      s.resolve(RunRewrite, VcsHistoryMessage.RewriteFailed({ problem: { message: 'conflict', hint: '' } }))
      s.send(VcsHistoryMessage.OpenedRowMenu({ changeId: 'bbbbbbbb', x: 0, y: 0 }))
        .send(VcsHistoryMessage.PickedRowAction({ action: 'abandon' }))
        .expectExact(AskAbandon.make({ changeId: 'bbbbbbbb', label: 'bbbb “fix: b”' }))
      s.resolve(AskAbandon, VcsHistoryMessage.AnsweredAbandon({ changeId: 'bbbbbbbb', confirmed: true })).expectExact(
        RunRewrite.make({ root, rewrite: { _tag: 'Abandon', revision: 'bbbbbbbb' } }),
      )
      s.resolve(RunRewrite, VcsHistoryMessage.Rewrote({ output: '' })).expectHas(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
    }),
  )

  it.effect('story: a dropped bookmark, tag or revision moves onto the row; a drop that changes nothing does nothing', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(VcsHistoryNoDeps, {})
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
        .emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
        .resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
        .resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: '' }))
      s.send(VcsHistoryMessage.DragEntered({ changeId: 'kkkkkkkk' }))
      assert.strictEqual(s.model.dropOver, 'kkkkkkkk')
      // `main` already names the trunk: dropping it there changes nothing.
      s.send(VcsHistoryMessage.Dropped({ changeId: 'kkkkkkkk', data: { [dragTypes.bookmark]: 'main' } }))
      assert.isNull(s.model.dropOver)
      s.expectNone()
      s.send(VcsHistoryMessage.Dropped({ changeId: 'aaaaaaaa', data: { [dragTypes.bookmark]: 'main' } })).expectExact(
        RunRewrite.make({ root, rewrite: { _tag: 'Bookmark', name: 'main', revision: 'aaaaaaaa' } }),
      )
      s.resolve(RunRewrite, VcsHistoryMessage.Rewrote({ output: '' })).expectHas(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.send(VcsHistoryMessage.Dropped({ changeId: 'bbbbbbbb', data: { [dragTypes.tag]: 'v1' } })).expectExact(
        RunRewrite.make({ root, rewrite: { _tag: 'Tag', name: 'v1', revision: 'bbbbbbbb' } }),
      )
      s.resolve(RunRewrite, VcsHistoryMessage.Rewrote({ output: '' })).expectHas(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.send(VcsHistoryMessage.Dropped({ changeId: 'bbbbbbbb', data: { [dragTypes.revision]: 'aaaaaaaa' } })).expectExact(
        RunRewrite.make({ root, rewrite: { _tag: 'Rebase', revision: 'aaaaaaaa', onto: 'bbbbbbbb', what: 'source' } }),
      )
      s.resolve(RunRewrite, VcsHistoryMessage.Rewrote({ output: '' })).expectHas(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
    }),
  )

  it.effect('scene: a git repository draws Git, and Undo is disabled with the reason', () =>
    Effect.gen(function* () {
      const s = yield* opened('git')
      s.expect(Locator.attr('data-vcs-title')).toHaveText('Git')
      s.expect(Locator.attr('data-vcs-action', 'undo')).toBeDisabled()
      s.expect(Locator.attr('data-vcs-action', 'undo')).toHaveAttribute('data-tip', /git reflog/)
      s.expect(Locator.attr('data-vcs-action', 'fetch')).toBeDisabled(false)
    }),
  )

  it.effect('scene: a failed read shows its message and the one next step, and Refresh reads again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(VcsHistoryNoDeps, {})
      s.resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
      s.resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: '' }))
      s.resolve(
        LoadLog,
        VcsHistoryMessage.LoadFailed({
          problem: { message: '/tmp/x is not inside a jj or git repository.', hint: 'Pass `--root <path>` naming a jj or git repository on this machine.' },
        }),
      )
      s.expect(Locator.attr('data-vcs-problem')).toHaveText(/not inside a jj or git repository/)
      s.expect(Locator.attr('data-vcs-hint')).toHaveText(/--root <path>/)
      s.click(Locator.attr('data-vcs-action', 'refresh'))
      s.expectHas(LoadLog.make({ root: null, revset: '', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now })).emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
      s.expect(Locator.attr('data-vcs-problem')).toBeAbsent()
    }),
  )

  it.effect('scene: the tab is named after the repository tool: Jujutsu, then Git when the picker names a git checkout', () =>
    Effect.gen(function* () {
      const s = yield* opened('jj')
      // Reading the same kind again names nothing new: the tab keeps its title.
      s.click(Locator.attr('data-vcs-action', 'refresh'))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.expectNone()
      s.click(Locator.attr('data-vcs-action', 'refresh'))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('git'), now })).emitted(VcsHistoryEvents.TitleChanged({ title: 'Git' }))
    }),
  )

  it.effect('scene: a typed revset is what Filter reads, and the search narrows the rows on the page', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-vcs-action', 'filter'))
      s.type(Locator.attr('id', 'vcs-history-revset'), 'mine()')
      s.submit(Locator.attr('id', 'vcs-history-revset'))
      s.expectExact(LoadLog.make({ root: null, revset: 'mine()', hideEmpty: true, limit: 200 }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.click(Locator.attr('data-vcs-action', 'search'))
      s.type(Locator.attr('id', 'vcs-history-search'), 'feat-a')
      s.expect(Locator.attr('data-vcs-revision')).toHaveCount(1)
      s.expect(row('aaaaaaaa')).toExist()
    }),
  )

  it.effect('scene: two panels keep their own search and selection (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one.click(Locator.attr('data-vcs-landmark', 'current'))
      one.resolve(HtmlCommand.ScrollIntoView, { found: true })
      one.resolve(ShowRevision, VcsHistoryMessage.ShowFailed({ changeId: 'wwwwwwww', problem: { message: 'gone', hint: '' } }))
      one.click(Locator.attr('data-vcs-action', 'search'))
      one.type(Locator.attr('id', 'vcs-history-search'), 'fix')
      one.expect(Locator.attr('data-vcs-revision')).toHaveCount(1)
      two.expect(Locator.attr('data-vcs-revision')).toHaveCount(6)
      two.expect(Locator.attr('id', 'vcs-history-search')).toBeAbsent()
      two.expect(Locator.attr('aria-selected', 'true')).toHaveCount(0)
      two.expectNone()
    }),
  )

  it.effect('scene: opened on a revision (a revision chip), it selects that row, reads it and scrolls to it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(VcsHistoryNoDeps, {})
      // The focus can arrive before the log: the row is selected once the log holds it.
      s.resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: 'aaaa' }))
      s.resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now })).emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
      s.expectHas(ShowRevision.make({ root, changeId: 'aaaaaaaa' }))
      s.resolve(HtmlCommand.ScrollIntoView, { found: true })
      s.expect(Locator.inside(row('aaaaaaaa'), Locator.attr('role', 'option'))).toHaveAttribute('aria-selected', 'true')
      s.resolve(ShowRevision, VcsHistoryMessage.Shown({ detail: { changeId: 'aaaaaaaa', description: 'feat: a', files: [] } }))
      s.expect(Locator.attr('data-vcs-detail', 'aaaaaaaa')).toExist()
    }),
  )

  it.effect('scene: a revision the view leaves out reads the revisions around it, and one still missing says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(VcsHistoryNoDeps, {})
      s.resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [] }))
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now })).emitted(VcsHistoryEvents.TitleChanged({ title: 'Jujutsu' }))
      s.resolve(ReadFocus, VcsHistoryMessage.FocusAsked({ revision: 'zzzz' }))
      const around = 'ancestors(zzzz, 8) | descendants(zzzz, 8)'
      s.expectExact(LoadLog.make({ root: null, revset: around, hideEmpty: true, limit: 200 }))
      s.expect(Locator.attr('id', 'vcs-history-revset')).toHaveValue(around)
      s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj'), now }))
      s.expect(Locator.attr('data-vcs-notice')).toHaveText('Revision zzzz is not in this repository')
      s.expectNone()
    }),
  )
})
