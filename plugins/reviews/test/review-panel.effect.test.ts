import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Menu, MenuEvents } from '@effect/ui-kit'
import { IslandEvents } from '@maocode/web-plugin'
import { pageMenuItems } from '@maocode/web-plugin/menu-items'
import { pagePathOpeners } from '@maocode/web-plugin/path-openers'
import { Effect } from 'effect'
import type { ThreadDiff } from '../src/thread-diff.ts'
import Island, { Comment, Review, ReviewNoDeps, ReviewMessage, LoadImage, LoadThreadDiff, MarkViewed, RevealHunk } from '../src/ui/review.ts'
import { reviewPanel } from '../src/ui-metadata.ts'

/**
 * Review is the reviews plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/review` island under the id layouts and links already name, so the page carries none of it.
 */

describe('Review is the reviews plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(reviewPanel, { plugin: 'reviews', id: 'review', multiple: true })
    assert.deepStrictEqual(reviewPanel.params, ['threadId'])
    assert.deepStrictEqual(reviewPanel.source, { _tag: 'Island', module: '@maocode/reviews/ui/review' })
    assert.strictEqual(Island.component, Review)
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ReviewNoDeps, {})
      const second = yield* HtmlScene.make(ReviewNoDeps, {})
      first.resolve(LoadThreadDiff, ReviewMessage.Failed({ message: 'boom' }))
      second.resolve(
        LoadThreadDiff,
        ReviewMessage.Loaded({
          comments: [],
          diff: {
            threadId: 't2',
            base: '',
            source: 'none',
            files: [],
            stats: { files: 0, additions: 0, deletions: 0, binary: 0 },
            repos: [],
            truncated: false,
            note: '',
          },
        }),
      )
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})

const fileOf = (path: string, fingerprint: string, viewed: boolean): ThreadDiff['files'][number] => ({
  path,
  oldPath: null,
  status: 'modified',
  additions: 1,
  deletions: 0,
  binary: false,
  fingerprint,
  viewed,
  hunks: [
    {
      header: '@@ -1 +1,2 @@',
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 2,
      lines: [
        { kind: 'context', text: 'base', oldLine: 1, newLine: 1 },
        { kind: 'add', text: 'more', oldLine: null, newLine: 2 },
      ],
    },
  ],
})

const twoFiles = (viewed: { readonly a: boolean; readonly b: boolean }): ThreadDiff => ({
  threadId: 't1',
  base: 'abc',
  source: 'jj',
  files: [fileOf('a.ts', 'fa', viewed.a), fileOf('b.ts', 'fb', viewed.b)],
  stats: { files: 2, additions: 2, deletions: 0, binary: 0 },
  repos: [],
  truncated: false,
  note: null,
})

// Blind council 2026-12-06: in the split layout an added line was the row's only cell, so the grid put it in the old
// (left) column. GitHub's split view keeps the old cell empty beside an added line.
describe('The split layout', () => {
  it.effect('an added line sits in the new column, beside an empty old cell', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoFiles({ a: false, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .click(Locator.attr('data-review-layout', 'split'))
        .expect(Locator.attr('data-kind', 'add'))
        .toHaveAttribute('data-side', 'new')
        .expect(Locator.attr('data-aside-empty', 'old'))
        .toExist()
        .expect(Locator.attr('data-aside', 'old'))
        .toHaveText('1base')
    }),
  )
})

// A line comment is an annotation draft (plans/09-decisions.md): the line's words travel as its quote, the side with it,
// and the drafts already on a line draw under it; without the annotations plugin no input opens.
describe('line comments in the Review panel', () => {
  it.effect('writes a comment as an annotation draft quoting the line, and draws the drafts already on it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(
        LoadThreadDiff,
        ReviewMessage.Loaded({
          comments: [{ id: 'd1', path: 'a.ts', startLine: 1, side: 'new', comment: 'keep the base' }],
          diff: twoFiles({ a: false, b: false }),
        }),
      )
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-comment', 'd1'))
        .toHaveText(/keep the base/u)
        .click(Locator.attr('aria-label', 'new line 2 of a.ts'))
        .type(Locator.attr('aria-label', 'Comment on this line'), 'why more?')
        .submit(Locator.attr('data-review-editor', ''))
        .expectHas(Comment.make({ threadId: 't1', file: 'a.ts', line: 2, side: 'new', text: 'more', body: 'why more?' }))
        .resolve(Comment, ReviewMessage.Commented())
        .resolve(
          LoadThreadDiff,
          ReviewMessage.Loaded({
            comments: [
              { id: 'd1', path: 'a.ts', startLine: 1, side: 'new', comment: 'keep the base' },
              { id: 'd2', path: 'a.ts', startLine: 2, side: 'new', comment: 'why more?' },
            ],
            diff: twoFiles({ a: false, b: false }),
          }),
        )
        .expect(Locator.attr('data-comment', 'd2'))
        .toHaveText(/why more\?/u)
    }),
  )

  it.effect('opens no comment input without the annotations plugin', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: null, diff: twoFiles({ a: false, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .click(Locator.attr('aria-label', 'new line 2 of a.ts'))
        .expect(Locator.attr('data-review-editor', ''))
        .toBeAbsent()
    }),
  )
})

// GitHub's Viewed checkbox and dshfiles' `2/9 viewed` count: the mark names the version read, and the next file opens.
describe('Viewed files in the Review panel', () => {
  it.effect('the checkbox marks the version shown, counts the progress and moves on to the next unviewed file', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoFiles({ a: false, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-review-progress'))
        .toHaveText('0/2 viewed')
        .click(Locator.attr('data-review-viewed'))
        .expectExact(MarkViewed.make({ threadId: 't1', files: [{ path: 'a.ts', fingerprint: 'fa' }], viewed: true }))
        .expect(Locator.attr('data-review-progress'))
        .toHaveText('1/2 viewed')
        .expect(Locator.attr('data-file', 'a.ts'))
        .toHaveAttribute('data-viewed', 'true')
        .expect(Locator.attr('data-review-diff'))
        .toHaveAttribute('data-review-diff', 'b.ts')
        .resolve(MarkViewed, ReviewMessage.MarkedViewed())
        // `v` is the panel's key for the same toggle, on the file shown.
        .keydown(Locator.attr('data-review-hunks'), 'v')
        .expectExact(MarkViewed.make({ threadId: 't1', files: [{ path: 'b.ts', fingerprint: 'fb' }], viewed: true }))
        .expect(Locator.attr('data-review-progress'))
        .toHaveText('2/2 viewed')
        .resolve(MarkViewed, ReviewMessage.MarkedViewed())
    }),
  )

  it.effect('unchecking clears the mark, and a failed write puts the mark back and says why', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoFiles({ a: true, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-review-progress'))
        .toHaveText('1/2 viewed')
        .click(Locator.attr('data-review-viewed'))
        .expectExact(MarkViewed.make({ threadId: 't1', files: [{ path: 'a.ts', fingerprint: 'fa' }], viewed: false }))
        .expect(Locator.attr('data-review-progress'))
        .toHaveText('0/2 viewed')
        .resolve(MarkViewed, ReviewMessage.ViewedFailed({ message: 'boom', paths: ['a.ts'], viewed: true }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('boom')
        .expect(Locator.attr('data-review-progress'))
        .toHaveText('1/2 viewed')
    }),
  )
})

const imageFile = (path: string, status: 'added' | 'deleted'): ThreadDiff['files'][number] => ({
  path,
  oldPath: null,
  status,
  additions: 0,
  deletions: 0,
  binary: true,
  fingerprint: `f-${path}`,
  viewed: false,
  hunks: [],
})

const withImages: ThreadDiff = {
  threadId: 't1',
  base: 'abc',
  source: 'jj',
  files: [imageFile('shot.png', 'added'), fileOf('a.ts', 'fa', false), imageFile('old.gif', 'deleted')],
  stats: { files: 3, additions: 1, deletions: 0, binary: 2 },
  repos: [],
  truncated: false,
  note: null,
}

// GitHub and DSH's image-preview draw a changed image where a binary placeholder would be (VISION 5.17).
describe('Changed images in the Review panel', () => {
  it.effect('an added image is read from the thread workspace and drawn; a text file reads none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: withImages }))
        .expectExact(LoadImage.make({ threadId: 't1', path: 'shot.png' }))
        .resolve(LoadImage, ReviewMessage.ImageLoaded({ path: 'shot.png', src: 'data:image/png;base64,iVBO', bytes: 2048 }))
        .expect(Locator.attr('data-review-image', 'shot.png'))
        .toHaveAttribute('src', 'data:image/png;base64,iVBO')
        .expect(Locator.attr('data-review-image-size'))
        .toHaveText('2.0 KiB')
        .click(Locator.attr('data-file', 'a.ts'))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-review-image'))
        .toBeAbsent()
    }),
  )

  it.effect('a deleted image keeps the binary note, and a failed read says why without an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: withImages }))
        .expectExact(LoadImage.make({ threadId: 't1', path: 'shot.png' }))
        .resolve(LoadImage, ReviewMessage.ImageFailed({ path: 'shot.png', message: 'shot.png is over the size limit' }))
        .expect(Locator.attr('data-review-image-note'))
        .toHaveText('Image not drawn: shot.png is over the size limit')
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
        .click(Locator.attr('data-file', 'old.gif'))
        .expect(Locator.attr('data-review-no-hunks'))
        .toHaveText('Binary file: no line to comment on.')
        .expect(Locator.attr('data-review-image'))
        .toBeAbsent()
    }),
  )
})

// r34 sweep: a thread with no workspace drew one raw line with a backticked command; it is an empty state now.
describe('A thread with no workspace', () => {
  it.effect('draws the panel empty state with the note in plain words, never a raw backticked command', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(
        LoadThreadDiff,
        ReviewMessage.Loaded({
          comments: [],
          diff: {
            ...twoFiles({ a: false, b: false }),
            source: 'none',
            files: [],
            stats: { files: 0, additions: 0, deletions: 0, binary: 0 },
            note: 'This thread has no workspace yet: create one with `mao workspaces create --thread t1`.',
          },
        }),
      )
        .expect(Locator.attr('data-review-empty'))
        .toExist()
        .expect(Locator.text('No workspace yet'))
        .toExist()
        .expect(Locator.text('This thread has no workspace yet: create one with mao workspaces create --thread t1.'))
        .toExist()
    }),
  )
})

/** A changed file's ⋯ (and its right click) lists the plugins' `file` entries, filled with its path and thread (A1). */
describe("a changed file's menu lists the plugins' entries", () => {
  it.effect('an entry draws under the file’s ⋯ and runs its page command with the path', () =>
    Effect.gen(function* () {
      pageMenuItems.provide(() => [
        {
          _tag: 'MenuItem',
          plugin: 'host-open',
          id: 'editor',
          menu: 'file',
          title: 'Open in editor',
          command: 'page.hostopen.path',
          input: { path: '{path}', threadId: '{threadId}' },
        },
      ])
      yield* Effect.addFinalizer(() => Effect.sync(() => pageMenuItems.provide(() => [])))
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoFiles({ a: false, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .click(Locator.attr('data-file-menu', 'b.ts'))
        .expect(Locator.attr('data-file-menu-item', 'plugin:host-open/editor'))
        .toHaveText('Open in editor')
        .childEmit(Menu, 'file-menu', MenuEvents.Picked({ value: 'plugin:host-open/editor' }))
        .emitted(IslandEvents.RunCommand({ command: 'hostopen.path', input: { path: 'b.ts', threadId: 't1' } }))
        .expect(Locator.attr('data-file-menu-item', 'plugin:host-open/editor'))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect('the diff head opens the file at the hunk `n` is on, through the opener a plugin declares for it', () =>
    Effect.gen(function* () {
      pagePathOpeners.provide(() => [
        {
          _tag: 'PathOpener',
          plugin: 'host-open',
          id: 'editor',
          title: 'Open in editor',
          command: 'page.hostopen.path',
          input: { thread: '{threadId}', path: '{path}', line: '{line}' },
        },
      ])
      yield* Effect.addFinalizer(() => Effect.sync(() => pagePathOpeners.provide(() => [])))
      const twoHunks: ThreadDiff = {
        ...twoFiles({ a: false, b: false }),
        files: [
          {
            ...fileOf('a.ts', 'fa', false),
            hunks: [
              ...fileOf('a.ts', 'fa', false).hunks,
              {
                header: '@@ -20,2 +21,3 @@',
                oldStart: 20,
                oldLines: 2,
                newStart: 21,
                newLines: 3,
                lines: [
                  { kind: 'context', text: 'x', oldLine: 20, newLine: 21 },
                  { kind: 'add', text: 'y', oldLine: null, newLine: 22 },
                ],
              },
            ],
          },
        ],
      }
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoHunks }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-review-open'))
        .toHaveAttribute('aria-label', 'Open in editor: a.ts:2')
        .click(Locator.attr('data-review-open'))
        .emitted(IslandEvents.RunCommand({ command: 'hostopen.path', input: { thread: 't1', path: 'a.ts', line: 2 } }))
        .keydown(Locator.attr('data-review-hunks'), 'n')
        .expectMount(RevealHunk({ hunk: 1, reveal: 1 }))
        .click(Locator.attr('data-review-open'))
        .emitted(IslandEvents.RunCommand({ command: 'hostopen.path', input: { thread: 't1', path: 'a.ts', line: 22 } }))
    }).pipe(Effect.scoped),
  )

  it.effect('no open button while no plugin opens a path', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoFiles({ a: false, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-review-open'))
        .toBeAbsent()
    }),
  )

  it.effect('no ⋯ while no plugin adds a file entry', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReviewNoDeps, {})
      s.resolve(LoadThreadDiff, ReviewMessage.Loaded({ comments: [], diff: twoFiles({ a: false, b: false }) }))
        .expectMount(RevealHunk({ hunk: 0, reveal: 0 }))
        .expect(Locator.attr('data-file-menu', 'a.ts'))
        .toBeAbsent()
    }),
  )
})
