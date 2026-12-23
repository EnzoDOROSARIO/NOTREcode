import { assert, describe, it } from '@effect/vitest'
import type { Plugin } from 'vite'
import { hotTransform } from '../src/vite-hot.ts'
import { webViteConfig } from '../src/vite-config.ts'

/**
 * A plugin hook with no `filter` is a call from rolldown into JavaScript for every module (`load`, `transform`) or every
 * import (`resolveId`) of the page, dependencies included, module text and all. A hook the build runs says up front what
 * it answers; YumCSS declares none, so the config wraps it (`StylesheetSources.plugin`).
 */

const root = new URL('..', import.meta.url).pathname

const isPlugin = (entry: unknown): entry is Plugin => typeof entry === 'object' && entry !== null && 'name' in entry
/** A code filter that names what to include as one pattern. */
const includesByPattern = (code: unknown): code is { readonly include: RegExp } =>
  typeof code === 'object' && code !== null && 'include' in code && code.include instanceof RegExp
const plugins = (webViteConfig({ root }).plugins ?? []).filter(isPlugin)

const perModuleHooks = ['resolveId', 'load', 'transform'] as const

describe('the web build’s plugin hooks', () => {
  it('name the modules they answer, so no hook is called for every module of the page', () => {
    const unfiltered = plugins
      .filter(plugin => plugin.apply !== 'serve')
      .flatMap(plugin =>
        perModuleHooks
          .filter(name => {
            const hook = plugin[name]
            return hook !== undefined && (typeof hook === 'function' || hook.filter === undefined)
          })
          .map(name => `${plugin.name} ${name}`),
      )
    assert.deepStrictEqual(unfiltered, [], 'give the hook a `filter` of the ids it answers')
  })

  it('the hot plugin still parses every module that can export a component', () => {
    const hook = plugins.find(plugin => plugin.name === 'notrecode:web-hot')?.transform
    if (hook === undefined || hook instanceof Function) return assert.fail('the hot plugin transforms through a filter')
    const code = hook.filter?.code
    if (!includesByPattern(code)) return assert.fail('the filter names the calls that make a component')
    const definition = "const Def = Html.component({ name: 'Probe' })"
    for (const source of [
      `${definition}\nexport const Probe = Def.make({})\n`,
      `${definition}\nexport const Probe = Def\n  .make({})\n  .pipe(Component.provide([]))\n`,
      `export const Probe = Component.provide([layer])\n`,
    ]) {
      assert.isDefined(hotTransform(source, `${root}src/probe.ts`), source)
      assert.match(source, code.include)
    }
  })
})
