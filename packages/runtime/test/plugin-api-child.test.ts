import { assert, describe, it } from '@effect/vitest'
import { pluginApiModules } from '../src/plugin-api-modules.ts'
import { specifiers } from '../src/plugin-api-child.ts'

/**
 * `dist/isolation/plugin-api.mjs` is built from `plugin-api-child.ts` and read by an isolated child instead of the
 * per-package files a checkout names. The two lists must stay one list: a module a host registers but the bundle does not
 * answer is a plugin file that works in-process and fails when the same installation runs the plugin isolated.
 */
describe('the plugin API a bundled child answers', () => {
  it('names exactly the modules this host registers', () => {
    assert.deepStrictEqual([...specifiers].sort(), pluginApiModules.map(module => module.specifier).sort())
  })
})
