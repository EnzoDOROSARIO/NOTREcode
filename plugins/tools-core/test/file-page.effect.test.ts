import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { PageFrame } from '@notrecode/runtime-contracts/page-frame'
import { Effect } from 'effect'
import { PathOutsideWorkspace } from '../src/contracts.ts'
import { CopyPath, FilePageMessage, FilePageNoDeps, ReadFile, refusal, SaveFile, Shown, WritePage } from '../src/ui/file-page.ts'

const opened = (path: string, shown: typeof Shown.Type) =>
  Effect.map(HtmlScene.make(FilePageNoDeps, { path, thread: 't1' }), s =>
    s.expectExact(ReadFile.make({ path, thread: 't1' })).resolve(ReadFile, FilePageMessage.Read({ shown })),
  )

describe('a file in a browser tab of its own', () => {
  it.effect('draws a page in the frame that has its own policy, never as a document of the app', () =>
    Effect.gen(function* () {
      const s = yield* opened('/w/.tmp/one.html', Shown.Page({ source: '<p>one</p>' }))
      const frame = Locator.attr('data-file-page', 'page')
      s.expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
      s.expect(frame).toHaveAttribute('src', PageFrame.path)
      s.expectMount(WritePage({ source: '<p>one</p>' }))
    }),
  )

  it.effect('shows a text file as text and a picture as a picture', () =>
    Effect.gen(function* () {
      const text = yield* opened('notes.md', Shown.Text({ text: '<b>plain</b>' }))
      text.expect(Locator.attr('data-file-page', 'text')).toHaveText('<b>plain</b>')
      const picture = yield* opened('a.png', Shown.Picture({ src: 'data:image/png;base64,AA==' }))
      picture.expect(Locator.attr('data-file-page', 'picture')).toExist()
    }),
  )

  it.effect('says in one line why a file is not shown, with a button that helps', () =>
    Effect.gen(function* () {
      const notice = Locator.attr('data-file-page', 'refused')
      const big = yield* opened('runs.bin', Shown.Refused({ reason: 'This file has no preview.', step: 'download' }))
      big
        .click(HtmlLocator.role('button', { name: 'Download' }))
        .expectExact(SaveFile.make({ path: 'runs.bin', thread: 't1' }))
        .resolve(SaveFile, FilePageMessage.Downloaded({ problem: 'The disk is full.' }))
        .expect(notice)
        .toHaveText(/The disk is full/u)
      const gone = yield* opened('gone.html', Shown.Refused({ reason: 'This file does not exist on the server.', step: 'retry' }))
      gone
        .click(HtmlLocator.role('button', { name: 'Try again' }))
        .expectExact(ReadFile.make({ path: 'gone.html', thread: 't1' }))
        .resolve(ReadFile, FilePageMessage.Read({ shown: Shown.Text({ text: 'back' }) }))
        .expect(Locator.attr('data-file-page', 'text'))
        .toHaveText('back')
    }),
  )

  it.effect('offers no Download for a file outside the folders: its path to copy, and the setting that opens its folder', () =>
    Effect.gen(function* () {
      const path = '/Users/someone/another-project/reports/numbers.html'
      const s = yield* opened(path, Shown.Refused({ reason: 'This file is outside the folders this project shows.', step: 'folder' }))
      s.expect(HtmlLocator.role('button', { name: 'Download' })).toBeAbsent()
      s.expect(Locator.attr('data-file-page', 'path')).toHaveText(path)
      s.expect(HtmlLocator.role('link', { name: 'Open Read roots' })).toHaveAttribute('href', '/?view=settings&settings=config:tools&configQ=tools.readRoots')
      s.click(HtmlLocator.role('button', { name: 'Copy path' }))
        .expectExact(CopyPath.make({ path }))
        .resolve(CopyPath, FilePageMessage.CopiedPath({ copied: true }))
        .expect(HtmlLocator.role('button', { name: 'Copied' }))
        .toExist()
      s.click(HtmlLocator.role('button', { name: 'Copied' }))
        .resolve(CopyPath, FilePageMessage.CopiedPath({ copied: false }))
        .expect(Locator.attr('data-file-page', 'refused'))
        .toHaveText(/did not allow the copy/u)
    }),
  )

  it.effect('says a refused read by its cause: another folder has a setting, a file that holds a key has none', () =>
    Effect.gen(function* () {
      const outside = new PathOutsideWorkspace({ path: 'x', root: '/w', hint: '' })
      assert.deepStrictEqual(refusal(outside, 'reports/out.html'), {
        ...Shown.Refused({ reason: 'This file is outside the folders this project shows.', step: 'folder' }),
      })
      assert.strictEqual(refusal(outside, '/w/.env').step, 'none')
      const s = yield* opened('/w/.env', refusal(outside, '/w/.env'))
      s.expect(HtmlLocator.role('link', { name: 'Open Read roots' })).toBeAbsent()
      s.expect(HtmlLocator.role('button', { name: 'Copy path' })).toExist()
    }),
  )
})
