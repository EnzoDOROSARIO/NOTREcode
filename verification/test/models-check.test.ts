import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { providerSmokes } from '../src/checks/models.ts'

/**
 * plans/17 M1: `models/deepseek-flash` asked `api.deepseek.com` for `deepseek/deepseek-v4.1-flash`, a gateway name that
 * API never serves, and only a live key would have said so. The catalog rows are plain data in each provider file
 * (`plugins/models/src/deepseek.ts`, `anthropic.ts`), so a keyless unit test reads them back and compares.
 */

/** The repository root: this file sits two directories below it. */
const repoRoot = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', '..'))

/** The `name:` of every `CatalogEntry` in a provider's source: the model names that provider actually serves. */
const catalogNames = (source: string): ReadonlyArray<string> => [...source.matchAll(/\bname: '([^']+)'/g)].map(match => match[1]!)

describe('the models periodic checks name a model their provider serves', () => {
  it.effect('finds every smoke model in its own provider catalog', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* repoRoot

      for (const smoke of providerSmokes) {
        const [provider, ...rest] = smoke.model.split('/')
        const source = yield* fs.readFileString(path.join(root, 'plugins/models/src', `${provider}.ts`))
        // The prefixed id the check sends against the provider's own, unprefixed catalog row.
        expect(catalogNames(source), `${smoke.id} sends ${smoke.model}`).toContain(rest.join('/'))
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
