// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { IslandParams } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { documentVersion, emptyLayout, Layouts } from '../src/layout/index.ts'
import { createRegistry } from '../src/ui/body.ts'
import { appeared, mounted, registerDemoKinds } from './ui-host.ts'

/**
 * Owner round 33 #5 (r33-img5): the bottom panel's last control drew the same chevron as the strip's All tabs list beside
 * it, so "put the panel away" read as "list tabs". It minimises the panel to its strip, as a JetBrains tool window's Hide
 * leaves its stripe button to bring it back, and says so: the bottom-panel glyph VS Code's layout controls draw, and
 * Minimise / Restore with its key.
 */
describe("the bottom panel's minimise control", () => {
  it.effect('draws its own glyph, not the All tabs chevron, and names what it does', () =>
    Effect.gen(function* () {
      const registry = createRegistry<IslandParams>()
      registerDemoKinds(registry)
      const thread = Layouts.openPanel(emptyLayout, { kind: 'thread', params: { threadId: 't1' }, title: 'One' })
      const layout = Layouts.openPanel(thread, { kind: 'notes', to: { _tag: 'Bottom', index: 0 } })
      const element = yield* mounted({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) })
      const toggle = yield* appeared(element, '[data-wb-bottom-toggle]')
      const tabs = element.querySelector('[data-wb-bottom] [data-wb-tabs-menu]')
      assert.notStrictEqual(toggle.firstElementChild?.className, tabs?.firstElementChild?.className, 'the toggle looks like the All tabs list')
      assert.strictEqual(toggle.getAttribute('aria-label'), 'Minimise the bottom panel')
    }).pipe(Effect.scoped),
  )
})
