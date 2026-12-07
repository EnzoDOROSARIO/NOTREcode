import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsAsset, pluginsCatalog, pluginsList } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

/**
 * The build carries its own marketplace (plans/work/marketplace-plan.md D1): `plugins.catalog` answers every plugin
 * the installation lists with its catalog page and `features.json`, with no docs build, and `plugins.asset` serves a
 * built-in's screenshot the catalog names — never another file of the checkout.
 */
describe('plugins.catalog', () => {
  it.live(
    'lists every plugin with its features and screenshots, filters by every word of a query, and serves a named screenshot',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The public index has its own test (plugin-index.test.ts); this one never reaches the network.
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false } } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const listed = yield* kernel.invoke(pluginsList, {})
            const { entries } = yield* kernel.invoke(pluginsCatalog, {})
            assert.deepStrictEqual(entries.map(entry => entry.id).sort(), listed.map(plugin => plugin.id).sort())
            assert.deepStrictEqual(
              entries.map(entry => entry.name),
              entries.map(entry => entry.name).toSorted((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' })),
              'by name, case and accents aside, as localeCompare orders them',
            )

            // The date a card shows as "Updated": the commit date of the last change to the plugin's own directory, read
            // from the checkout this build runs from; a build outside a checkout dates nothing.
            const managerDate = entries.find(entry => entry.id === 'plugin-manager')?.updatedAt
            assert.isNumber(managerDate)
            assert.isAbove(managerDate ?? 0, Date.parse('2000-01-01'))
            for (const entry of entries) if (entry.updatedAt !== null) assert.isAbove(entry.updatedAt, Date.parse('2000-01-01'))

            const manager = entries.find(entry => entry.id === 'plugin-manager')
            assert.include(manager?.features.map(feature => feature.id) ?? [], 'publish-github')
            assert.isNotNull(manager?.pitch)

            const narrowed = yield* kernel.invoke(pluginsCatalog, { query: 'publish GITHUB' })
            assert.include(
              narrowed.entries.map(entry => entry.id),
              'plugin-manager',
            )
            assert.isBelow(narrowed.entries.length, entries.length)
            assert.deepStrictEqual((yield* kernel.invoke(pluginsCatalog, { query: 'zzz-no-such-word' })).entries, [])

            const shown = entries.find(entry => entry.kind === 'builtin' && entry.screenshots.length > 0)
            const pair = shown?.screenshots[0]
            assert.isDefined(shown)
            assert.isDefined(pair)
            const served = yield* kernel.invoke(pluginsAsset, { id: shown?.id ?? '', file: pair?.desktop ?? '' })
            assert.strictEqual(served.mediaType, 'image/png')
            assert.isAbove(served.size, 0)

            const refused = yield* Effect.flip(kernel.invoke(pluginsAsset, { id: shown?.id ?? '', file: 'package.json' }))
            assert.include(refused.message, 'not a screenshot the catalog names')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
