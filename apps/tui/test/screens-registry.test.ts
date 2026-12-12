import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { contributedScreens } from '../src/app/screens.gen.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'

/**
 * A plugin screen is declared data first: its manifest row lists it in the palette and under its `/slash` name, and its
 * module loads the first time the screen opens. These prove the order — the palette never imports a plugin's screen code,
 * and a remote connection only offers a screen whose operations it exposes.
 */

const local = { channel: 'local', selected: null, tools: null } as const
const remote = (operations: ReadonlyArray<string>) => ({ channel: 'remote', selected: null, tools: operations.map(operation => ({ operation })) }) as const

describe('the screen registry', () => {
  it('carries declaration data plus a loader, never the screen itself', () => {
    const declared = contributedScreens.find(screen => screen.screen === 'budgets')
    assert.isDefined(declared, 'the budgets plugin declares its screen in its manifest')
    assert.strictEqual(declared?.title, 'Budgets', 'the palette reads the title from the manifest row')
    assert.strictEqual(declared?.slash, 'budgets')
    assert.strictEqual(declared?.operations[0], 'budgets.status', 'the row names the operation the screen loads first')
    assert.strictEqual(typeof declared?.load, 'function', 'the module is a thunk, imported when the screen opens')
    assert.notProperty(declared ?? {}, 'rows', 'the row carries no screen code: its rows come from the module')
  })

  it('resolves an undeclared screen and a screen no plugin ships to nothing', () => {
    assert.strictEqual(ScreenRegistry.of('nope'), undefined)
    assert.strictEqual(ScreenRegistry.loader('nope'), undefined, 'a screen no plugin declares has no module to load')
  })

  it('a local install lists a plugin screen even when its plugin is off, so it stays discoverable', () => {
    assert.isDefined(ScreenRegistry.entries(local).find(entry => entry.id === 'budgets'))
  })

  it('a remote connection offers a plugin screen only once it exposes the operations the screen works on', () => {
    assert.isUndefined(ScreenRegistry.entries(remote([])).find(entry => entry.id === 'budgets'))
    assert.isUndefined(ScreenRegistry.entries(remote(['budgets.status'])).find(entry => entry.id === 'budgets'))
    assert.isDefined(ScreenRegistry.entries(remote(['budgets.status', 'budgets.resume'])).find(entry => entry.id === 'budgets'))
  })

  it('a local install lists every core screen even before tools.list answers, so /portals is never unknown', () => {
    const beforeTools = { channel: 'local', selected: 't1', tools: null } as const
    const listed = ScreenRegistry.entries(beforeTools).map(entry => entry.id)
    // A local install runs the same plugins as `notre portals` and `notre team`: the screen is there from the first frame,
    // and says how to turn its plugin on when the plugin is off, instead of the command list saying `nothing matches`.
    assert.include(listed, 'portals')
    assert.include(listed, 'team')
  })

  it('a remote connection keeps the gate: a core screen whose operation it does not expose stays out', () => {
    const remoteThread = { channel: 'remote', selected: 't1', tools: [] } as const
    const listed = ScreenRegistry.entries(remoteThread).map(entry => entry.id)
    assert.notInclude(listed, 'portals')
    assert.notInclude(listed, 'team')
  })

  it.effect('loads the plugin module on demand, and keeps the opened screen for the rest of the run', () =>
    Effect.gen(function* () {
      const load = ScreenRegistry.loader('budgets')
      assert.isDefined(load, 'the budgets plugin declares a ./tui/budgets module')
      if (load === undefined) return yield* Effect.die('the budgets plugin declares no screen module')
      const spec = yield* Effect.promise(() => load())
      assert.strictEqual(spec.id, 'budgets')
      assert.strictEqual(ScreenRegistry.remember(spec).id, 'budgets')
      assert.strictEqual(ScreenRegistry.of('budgets'), spec, 'the opened screen is known by id')
    }),
  )
})
