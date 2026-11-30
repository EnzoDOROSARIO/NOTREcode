// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { WebCommands } from '../src/web/ui-control/commands.ts'
import { loadShellActions } from '../src/web/views/palette.ts'
import { Shortcuts } from '../src/web/views/shortcuts-component.ts'
import { type Shortcut, type ShortcutGroup, shortcutClashes, shortcutGroups } from '../src/web/views/shortcuts-list.ts'

/**
 * The shortcut sheet's rows are bindings to commands (golden rule 12): every key the sheet lists names a command id the
 * page's controller registers, so the sheet can print an id a script runs, and no scope binds one key twice. The check
 * reads the same data the sheet draws, so a row that loses its command, names one the controller never declared, or
 * clashes with its neighbour fails here instead of shipping a key that does nothing.
 */

const registered = new Set(WebCommands.of(await Effect.runPromise(loadShellActions)).map(command => command.id))

/** The sheet's own list with one more row in a group: the clash a copy of the list can carry, which the real one cannot. */
const plusRow = (title: string, shortcut: Shortcut): ReadonlyArray<ShortcutGroup> =>
  shortcutGroups.map(group => (group.title === title ? { ...group, shortcuts: [...group.shortcuts, shortcut] } : group))

/** The sheet's own list with one row's commands replaced: a misspelt id, or a key that lost the command it ran. */
const withCommands = (keys: string, commands: ReadonlyArray<string>): ReadonlyArray<ShortcutGroup> =>
  shortcutGroups.map(group => ({
    ...group,
    shortcuts: group.shortcuts.map(shortcut => (shortcut.keys.join('+') === keys ? { ...shortcut, commands } : shortcut)),
  }))

describe('the shortcut sheet’s bindings', () => {
  it('names only commands the page registers, once per key and scope', () => {
    assert.deepEqual(shortcutClashes(shortcutGroups, registered), [])
    const named = new Set(shortcutGroups.flatMap(group => group.shortcuts).flatMap(shortcut => shortcut.commands))
    // Written out on purpose: which keys are commands is a decision a person reviews, so a row that loses its command
    // fails here instead of quietly printing nothing.
    for (const id of ['page.palette.open', 'page.shortcuts.open', 'page.overlays.dismiss', 'page.composer.send', 'page.thread.open', 'page.run.interrupt'])
      assert.isTrue(named.has(id), `the sheet names ${id}`)
    // A key the page answers inside the focused field or row has no command to name, and says so by naming none.
    for (const keys of ['Shift+Enter', 'ArrowUp', 'ArrowDown'])
      assert.deepEqual(
        shortcutGroups
          .flatMap(group => group.shortcuts)
          .filter(shortcut => shortcut.keys.join('+') === keys)
          .map(shortcut => shortcut.commands),
        [[]],
        keys,
      )
  })

  it('fails when one scope binds the same key twice, naming both rows', () => {
    const clashing = plusRow('Anywhere', { keys: ['Mod', 'K'], action: 'Reopen the palette', commands: ['page.palette.open'] })
    const findings = shortcutClashes(clashing, registered)
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.keys, 'Mod+K')
    assert.equal(findings[0]?.group, 'Anywhere')
    assert.include(findings[0]?.message ?? '', 'Open the command palette')
    assert.include(findings[0]?.message ?? '', 'Reopen the palette')
    assert.include(findings[0]?.message ?? '', 'Mod+K')
  })

  it('fails when a binding names a command the page does not register, naming the row and the id', () => {
    const findings = shortcutClashes(withCommands('Mod+K', ['page.palette.opne']), registered)
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.keys, 'Mod+K')
    assert.include(findings[0]?.message ?? '', 'page.palette.opne')
    assert.include(findings[0]?.message ?? '', 'Open the command palette')
    // A row that escaped the sheet's list is the same defect as a misspelt one: neither is a command the page runs.
    assert.equal(shortcutClashes(withCommands('Mod+K', []), registered).length, 0)
  })

  it.effect('scene: the sheet prints each binding’s command id beside its keys, and the filter finds a row by it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shortcuts, {})
      s.expect(Locator.attr('data-command', 'page.palette.open'))
        .toHaveText('page.palette.open')
        // Interrupt then send: the one key that runs two commands draws both, under its own row.
        .expect(Locator.attr('data-command', 'page.run.interrupt'))
        .toHaveText('page.run.interrupt')
        .expect(Locator.attr('data-command', 'page.composer.send'))
        .toHaveCount(2)
        // The row a person reads keeps its key and its action: the id sits beneath it, small, so the sheet stays a sheet.
        .expect(Locator.attr('data-shortcut', 'Mod+K'))
        .toHaveText(/Open the command palette$/u)
        .fire(Locator.attr('id', 'shortcuts-search'), 'input', { value: 'page.composer.send' })
        .expect(Locator.attr('data-shortcut-group', 'Composer'))
        .toExist()
        .expect(Locator.attr('data-shortcut-group', 'Lists and panels'))
        .toBeAbsent()
    }),
  )
})
