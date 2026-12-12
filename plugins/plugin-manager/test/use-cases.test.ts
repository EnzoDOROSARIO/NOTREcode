import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins } from '@notrecode/runtime'
import marketplace from '../src/marketplace.gen.json' with { type: 'json' }
import { pluginManagerBuiltin } from '../src/builtin.ts'

/**
 * Owner round 35 (image 12): a plugin's page must say what it is for, with real-world examples. Every built-in's catalog
 * page (`docs/catalog/<id>.md`) carries at least three numbered `## Use cases`, which `node --run regen` copies into
 * `marketplace.gen.json` and the plugin page draws first. A built-in with fewer fails here, naming the file to write.
 */
const minimum = 3

describe('built-in use cases', () => {
  it('every built-in has at least three real-world use cases on its catalog page', () => {
    const lines = new Map(marketplace.map(line => [line.id, line.useCases]))
    const ids = [...builtinPlugins.map(plugin => plugin.id), pluginManagerBuiltin.id]
    const short = ids.filter(id => (lines.get(id)?.length ?? 0) < minimum)
    assert.deepStrictEqual(
      short.map(id => `docs/catalog/${id}.md has ${lines.get(id)?.length ?? 0}`),
      [],
      `Write a "## Use cases" list of at least ${minimum} real situations in each page above, then run node --run regen.`,
    )
  })
})
