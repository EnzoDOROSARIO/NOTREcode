import { assert, describe, it } from '@effect/vitest'
import { Stream } from 'effect'
import { PluginComposer } from '../src/composer.ts'

/**
 * The thread composer a plugin island borrows (`src/composer.ts`): nothing happens before the page lends it, and once
 * lent, a plugin's `+` opens the list of the host it names.
 */
describe('the composer the page lends to plugin islands', () => {
  it('a + pressed before the page lent its composer does nothing, and after the loan opens the named list', () => {
    const opened: Array<string> = []
    PluginComposer.browse('backlog-mentions')
    assert.deepStrictEqual(opened, [], 'nothing is lent yet')
    PluginComposer.lend({ complete: () => Stream.never, browse: menuId => opened.push(menuId) })
    PluginComposer.browse('backlog-mentions')
    assert.deepStrictEqual(opened, ['backlog-mentions'])
  })
})
