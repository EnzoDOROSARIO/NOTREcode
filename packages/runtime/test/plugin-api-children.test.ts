import { assert, describe, it } from '@effect/vitest'
import { childModulesFor } from '../src/plugin-api.ts'

/**
 * What an isolated child registers for the plugin API. A checkout names each package's own file; a build ships one file
 * (`dist/isolation/plugin-api.mjs`) that answers every specifier. A build that a partial `node_modules` let resolve a
 * few of them used to name only those, and the child then failed every other import of the plugin with "… is not
 * provided by this notrecode process": the plugin read as broken, and `--grant trusted` was the only way past it.
 */
describe('childModulesFor', () => {
  const kernel = { specifier: '@notrecode/kernel/operation', url: 'file:///repo/packages/kernel/src/operation.ts' }
  const mcp = { specifier: '@notrecode/mcp', url: 'file:///repo/plugins/mcp/src/index.ts' }
  const bundled = 'file:///build/dist/isolation/plugin-api.mjs'

  it("names each package's own file when there is no build beside this program", () => {
    assert.deepStrictEqual(childModulesFor({ children: [kernel, mcp], bundled: undefined }), [kernel, mcp])
  })

  it('names the build one file for every specifier, even the few a partial installation resolves', () => {
    const children = [kernel, { specifier: '@notrecode/mcp' }, { specifier: '@notrecode/runtime' }]
    assert.deepStrictEqual(childModulesFor({ children, bundled }), [
      { specifier: '@notrecode/kernel/operation', url: bundled },
      { specifier: '@notrecode/mcp', url: bundled },
      { specifier: '@notrecode/runtime', url: bundled },
    ])
  })

  it('names the build one file when nothing resolves, the way a single-file binary runs', () => {
    assert.deepStrictEqual(childModulesFor({ children: [{ specifier: '@notrecode/kernel/operation' }], bundled }), [
      { specifier: '@notrecode/kernel/operation', url: bundled },
    ])
  })
})
