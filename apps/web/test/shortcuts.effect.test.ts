// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { bindingOf, listsBinding, shortcutGroups } from '../src/web/views/shortcuts-list.ts'
import { ChromeParts, ShortcutsMessage } from '../src/web/shell/chrome-parts.ts'
import { Shortcuts, ShortcutsEvents } from '../src/web/views/shortcuts-component.ts'

/**
 * The `?` shortcut sheet (`plans/onboarding.md`, chunk G): the bindings the shell really answers, grouped and
 * searchable; Escape or Close closes it. The drift case reads the shell's key handlers and fails when the sheet misses
 * one, so the list is derived from the handlers instead of drifting beside them (the shell's own keys are in
 * `shell/shell-subscriptions.ts`, the sheet's `?` in `shell/chrome-parts.ts`).
 */

const group = (title: string) => Locator.attr('data-shortcut-group', title)
const row = (binding: string) => Locator.attr('data-shortcut', binding)
const close = () => HtmlLocator.role('button', { name: 'Close' })
const search = () => Locator.attr('id', 'shortcuts-search')

/** The handler literals the sheet's rows rest on: a changed key in any of them fails the drift case below. */
const handlers: ReadonlyArray<{ readonly file: string; readonly binding: string; readonly source: string }> = [
  { file: 'shell/shell-subscriptions.ts', binding: 'Mod+K', source: "isMod(event) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k'" },
  { file: 'shell/shell-subscriptions.ts', binding: 'Escape', source: "event.key === 'Escape'" },
  { file: 'shell/chrome-parts.ts', binding: '?', source: "event.key === '?'" },
  // A sequence, not a chord: the two keys are read one after the other, so the row names the second key's table.
  { file: 'shell/key-sequence.ts', binding: 'G N', source: "sequenceKeys: ReadonlyArray<string> = ['N', 'S']" },
  { file: 'shell/key-sequence.ts', binding: 'G S', source: "sequenceKeys: ReadonlyArray<string> = ['N', 'S']" },
  { file: 'views/composer-component.ts', binding: 'Enter', source: "key !== 'Enter'" },
  // `/` on an empty composer opens the command list; typed mid-sentence it stays a slash.
  { file: 'views/composer-component.ts', binding: '/', source: "key === '/' && model.draft === '' && plain" },
  { file: 'views/composer-component.ts', binding: 'Shift+Enter', source: 'shift || alt' },
  { file: 'views/composer-component.ts', binding: 'Mod+Enter', source: 'meta || ctrl' },
  { file: 'views/palette-component.ts', binding: 'ArrowDown', source: "key === 'ArrowDown'" },
  { file: 'views/palette-component.ts', binding: 'ArrowUp', source: "key === 'ArrowUp'" },
  { file: 'views/palette-component.ts', binding: 'Enter', source: "key === 'Enter'" },
  { file: 'views/palette-component.ts', binding: 'Escape', source: "key === 'Escape'" },
  { file: 'views/thread-list-component.ts', binding: 'Mod+Enter', source: 'meta || ctrl' },
  { file: 'views/thread-list-component.ts', binding: 'Escape', source: "key === 'Escape'" },
]

describe('the shortcut sheet', () => {
  it('the shell opens and closes the sheet, and its list is data', () => {
    const opened = ChromeParts.shortcutsUpdate({ open: false }, ShortcutsMessage.Toggled())
    assert.isTrue(opened.open)
    assert.isFalse(ChromeParts.shortcutsUpdate(opened, ShortcutsMessage.Closed()).open)
    assert.isAtLeast(shortcutGroups.length, 2)
  })

  it.effect('scene: every group and binding the shell answers is listed, the modifier named for the platform', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shortcuts, {})
      const palette = yield* Effect.promise(() => Promise.resolve(globalThis.navigator?.platform ?? ''))
      const mod = /mac|iphone|ipad/iu.test(palette) ? '⌘' : 'Ctrl'
      s.expect(Locator.attr('id', 'shortcuts-title'))
        .toHaveText('Keyboard shortcuts')
        .expect(group('Anywhere'))
        .toExist()
        .expect(row('Mod+K'))
        .toHaveText(`${mod}+KOpen the command palette`)
        .expect(group('Composer'))
        .toExist()
        .expect(row('Shift+Enter'))
        .toHaveText(/Start a new line/u)
        .expect(row('/'))
        .toHaveText(/Open the command list from an empty composer/u)
        .expect(group('Lists and panels'))
        .toExist()
        .expect(row('ArrowUp'))
        .toHaveText(/Move up through the rows/u)
        .expect(row('ArrowDown'))
        .toHaveText(/Move down through the rows/u)
        // A sequence reads as the two keys in turn, so nobody presses G and N together and expects a thread.
        .expect(group('Go to'))
        .toExist()
        .expect(row('G N'))
        .toHaveText('G then NStart a new thread')
        .expect(row('G S'))
        .toHaveText('G then SOpen Settings')
    }),
  )

  it.effect('scene: the filter narrows the groups, and a query that matches nothing says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shortcuts, {})
      // `steer` is in one action only: the filter narrows to the group that carries it.
      s.fire(search(), 'input', { value: 'steer' })
        .expect(group('Composer'))
        .toExist()
        .expect(group('Anywhere'))
        .toBeAbsent()
        .expect(group('Lists and panels'))
        .toBeAbsent()
        // A command id is searchable too, and `/` names the palette: the filter finds the row to copy it from.
        .fire(search(), 'input', { value: 'page.palette.open' })
        .expect(group('Anywhere'))
        .toExist()
        .expect(group('Composer'))
        .toExist()
        .fire(search(), 'input', { value: 'zzz' })
        .expect(Locator.attr('id', 'shortcuts-empty'))
        .toHaveText('No shortcut matches.')
        .expect(Locator.attr('id', 'shortcuts-groups'))
        .toBeAbsent()
        .expect(search())
        .toHaveAttribute('aria-label', 'Filter shortcuts')
    }),
  )

  it.effect('scene: Close and Escape both tell the shell the sheet is closed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shortcuts, {})
      s.click(close()).emitted(ShortcutsEvents.Closed())
      s.fire(Locator.attr('id', 'shortcuts'), 'keydown', { key: 'Escape' }).emitted(ShortcutsEvents.Closed())
      // The backdrop closes it too, as every dialog in the app does.
      s.click(Locator.attr('aria-hidden', 'true')).emitted(ShortcutsEvents.Closed())
      s.fire(search(), 'input', { value: 'enter' }).expect(Locator.attr('data-shortcut', 'Enter')).toExist()
    }),
  )

  it.layer(NodeServices.layer)(it => {
    it.effect('the sheet lists the shell’s real bindings, and no row names a key no handler answers', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const web = path.join(import.meta.dirname, '..', 'src', 'web')
        // Declared: each handler literal exists in the view it belongs to, and its binding is on the sheet.
        const sources = new Map<string, string>()
        for (const handler of handlers) {
          const source = sources.get(handler.file) ?? (yield* fs.readFileString(path.join(web, handler.file)))
          sources.set(handler.file, source)
          assert.include(source, handler.source, `${handler.file} still binds ${handler.binding}`)
          assert.isTrue(listsBinding(handler.binding), `the sheet lists ${handler.binding}, which ${handler.file} binds`)
        }
        // Nothing invented: every row is bound by the shell or by the sheet itself.
        const bound = new Set(handlers.map(handler => handler.binding))
        for (const shortcut of shortcutGroups.flatMap(entry => entry.shortcuts))
          assert.isTrue(bound.has(bindingOf(shortcut)), `${bindingOf(shortcut)} (${shortcut.action}) has no handler`)
        for (const shortcut of shortcutGroups.flatMap(entry => entry.shortcuts)) assert.isTrue(shortcut.action.trim() !== '')
      }),
    )
  })
})
