// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { listsBinding, shortcutGroups } from '../src/web/views/shortcuts-list.ts'
import { Shortcuts as ShortcutsHost } from '../src/web/views/shortcuts.ts'
import { Shortcuts, ShortcutsEvents } from '../src/web/views/shortcuts-component.ts'

/**
 * The `?` shortcut sheet (`plans/onboarding.md`, chunk G): the bindings the shell really answers, grouped and
 * searchable; Escape or Close closes it. The drift case reads the shell's key handlers and fails when the sheet misses
 * one, so the list is derived from the handlers instead of drifting beside them (the key `?` itself is wired by the
 * lead's `main.ts` hunk, in `shortcuts.ts`'s subscription).
 */

const group = (title: string) => Locator.attr('data-shortcut-group', title)
const row = (binding: string) => Locator.attr('data-shortcut', binding)
const close = () => HtmlLocator.role('button', { name: 'Close' })
const search = () => Locator.attr('id', 'shortcuts-search')

/** The handler literals the sheet's rows rest on: a changed key in any of them fails the drift case below. */
const handlers: ReadonlyArray<{ readonly file: string; readonly binding: string; readonly source: string }> = [
  { file: 'views/thread-view.ts', binding: 'Enter', source: "key !== 'Enter'" },
  { file: 'views/thread-view.ts', binding: 'Shift+Enter', source: 'modifiers.shiftKey' },
  { file: 'views/thread-view.ts', binding: 'Mod+Enter', source: 'modifiers.metaKey || modifiers.ctrlKey' },
  { file: 'views/palette-component.ts', binding: 'ArrowDown', source: "key === 'ArrowDown'" },
  { file: 'views/palette-component.ts', binding: 'ArrowUp', source: "key === 'ArrowUp'" },
  { file: 'views/palette-component.ts', binding: 'Enter', source: "key === 'Enter'" },
  { file: 'views/palette-component.ts', binding: 'Escape', source: "key === 'Escape'" },
  { file: 'views/thread-list-component.ts', binding: 'Mod+Enter', source: 'meta || ctrl' },
  { file: 'views/thread-list-component.ts', binding: 'Escape', source: "key === 'Escape'" },
]

describe('the shortcut sheet', () => {
  it('the sheet is the Foldkit host the lead attaches, and its list is data', () => {
    // The lead wires it in main.ts (`Bundle.withChild('shortcuts', Shortcuts)`): the name is the contract of that hunk.
    assert.strictEqual(ShortcutsHost.name, 'Shortcuts')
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
        .expect(group('Lists and panels'))
        .toExist()
        .expect(row('ArrowUp'))
        .toHaveText(/Move up through the rows/u)
        .expect(row('ArrowDown'))
        .toHaveText(/Move down through the rows/u)
    }),
  )

  it.effect('scene: the filter narrows the groups, and a query that matches nothing says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shortcuts, {})
      s.fire(search(), 'input', { value: 'palette' })
        .expect(group('Anywhere'))
        .toExist()
        .expect(group('Composer'))
        .toBeAbsent()
        .expect(group('Lists and panels'))
        .toBeAbsent()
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
        const main = yield* fs.readFileString(path.join(web, 'main.ts'))
        // Derived: every key the shell binds at page level is a row of the sheet.
        const shellBindings = [...main.matchAll(/\{ keys: '([^']+)'/gu)].flatMap(match => (match[1] === undefined ? [] : [match[1]]))
        for (const binding of shellBindings) assert.isTrue(listsBinding(binding), `the sheet lists ${binding}, which main.ts binds`)
        assert.include(shellBindings.join(' '), 'Mod+K')
        // The sheet's own key is bound where the sheet lives, so the row is true before the lead attaches it.
        const sheet = yield* fs.readFileString(path.join(web, 'views', 'shortcuts.ts'))
        assert.include(sheet, "{ keys: '?'")
        // Declared: each handler literal exists in the view it belongs to, and its binding is on the sheet.
        const sources = new Map<string, string>()
        for (const handler of handlers) {
          const source = sources.get(handler.file) ?? (yield* fs.readFileString(path.join(web, handler.file)))
          sources.set(handler.file, source)
          assert.include(source, handler.source, `${handler.file} still binds ${handler.binding}`)
          assert.isTrue(listsBinding(handler.binding), `the sheet lists ${handler.binding}, which ${handler.file} binds`)
        }
        // Nothing invented: every row is bound by the shell or by the sheet itself.
        const bound = new Set([...shellBindings, '?', ...handlers.map(handler => handler.binding)])
        for (const shortcut of shortcutGroups.flatMap(entry => entry.shortcuts))
          assert.isTrue(bound.has(shortcut.keys.join('+')), `${shortcut.keys.join('+')} (${shortcut.action}) has no handler`)
        for (const shortcut of shortcutGroups.flatMap(entry => entry.shortcuts)) assert.isTrue(shortcut.action.trim() !== '')
      }),
    )
  })
})
