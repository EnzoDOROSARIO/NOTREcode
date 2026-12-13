import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins, declaredBuiltins, fromDistribution } from '../src/builtins.ts'
import { distributionProfile } from '../src/config.ts'

/** The built-in ids the distribution's default profile names, in order: the set a release boots by default. */
const standardIds = Object.keys(distributionProfile.document.config?.plugins?.builtin ?? {})

describe('built-in entries from the distribution', () => {
  it('a distribution that leaves drop and webmcp out boots without those entries', () => {
    const without = standardIds.filter(id => id !== 'drop' && id !== 'webmcp')
    assert.isBelow(without.length, standardIds.length, 'the shipped default profile names both entries this proves are optional')
    // A build without the package cannot load the entry: the profile decides what boots, so leaving an id out drops it.
    const entries = fromDistribution({ declared: declaredBuiltins, ids: without })
    assert.deepStrictEqual(
      entries.map(entry => entry.id),
      without,
    )
  })

  it('an id the profile names that no entry declares is still a broken distribution', () => {
    assert.throws(() => fromDistribution({ declared: declaredBuiltins, ids: [...standardIds, 'not-a-plugin'] }), /not-a-plugin is listed but not declared/u)
  })

  it('the entries a plugin package carries are part of the declared set', () => {
    const carried = declaredBuiltins.filter(entry => entry.id === 'drop' || entry.id === 'webmcp').map(entry => entry.id)
    assert.deepStrictEqual(carried, ['drop', 'webmcp'], 'the generated table adds the packages that export ./builtin')
    assert.deepStrictEqual(
      builtinPlugins.filter(entry => carried.includes(entry.id)).map(entry => entry.id),
      ['webmcp', 'drop'],
      'and the shipped default profile selects them in its own order',
    )
  })
})
