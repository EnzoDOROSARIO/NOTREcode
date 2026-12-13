import { distributedBuiltinIds, distributionEntryFiles } from '@notrecode/runtime/distribution-entries'
import { Effect } from 'effect'
import type { Plugin } from 'rolldown'

/** One plugin package the bundle ships with a built-in entry, and the file its `./builtin` resolves to. */
export interface DistributionEntryFile {
  readonly package: string
  readonly entryPath: string
}

/**
 * The default profile's plugin index as the build reads it: every package the distribution ships with a `./builtin`
 * entry, resolved through the same index a source run boots from (`packages/runtime/src/distribution-entries.ts`).
 */
export const readDistributionEntries = Effect.fn('cli build distribution entries')(function* () {
  return yield* distributionEntryFiles({ home: undefined, ids: distributedBuiltinIds })
})

/**
 * The one module the build replaces: `distribution-bundle.ts` exports the placeholder `null`, and this `load` hook answers
 * it with each package's `import()` of its entry file, which the bundler turns into that entry's chunk. A bundle cannot
 * follow the `import(path)` a source run makes, so this map is how a release finds its built-in entries.
 */
export const distributionEntriesPlugin = (files: ReadonlyArray<DistributionEntryFile>): Plugin => ({
  name: 'notre-distribution-entries',
  load(id) {
    if (!id.replaceAll('\\', '/').endsWith('/packages/runtime/src/distribution-bundle.ts')) return null
    const rows = files.map(file => `  { package: ${JSON.stringify(file.package)}, load: () => import(${JSON.stringify(file.entryPath)}) },`)
    return `export const bundledDistribution = [\n${rows.join('\n')}\n]\n`
  },
})
