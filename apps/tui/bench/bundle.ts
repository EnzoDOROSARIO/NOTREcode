/**
 * The TUI bundle `notre` ships and `verification/bench/startup.ts --bundle` measures: one minified rolldown bundle for Node.
 *
 * The externals are the shared list (`tooling/build-externals.ts`): `@number0/iroh`'s `index.js` requires the
 * platform package whose `main` is a `.node` prebuild, and rolldown stops on those bytes with
 * `UNLOADABLE_DEPENDENCY ... stream did not contain valid UTF-8`. Keeping the addon out leaves the dynamic import as a
 * runtime specifier, which `carrier-iroh` reports as `IrohUnavailable` on a machine without the binding.
 * `test/bundle.system.test.ts` builds through this function, so the bench cannot drift from what it proves.
 *
 * `write: false` returns the chunks without touching the disk: `test/sandbox.test.ts` reads their module ids to prove the
 * scene viewer never reaches this graph, on the same options the release build uses.
 */
import { build } from 'rolldown'
import { bundleExternals } from '../../../tooling/build-externals.ts'

export const bundleTui = (options: { readonly entry: string; readonly outDir: string; readonly write?: boolean }) => {
  const inMemory = options.write === false
  const configuration = {
    input: options.entry,
    platform: 'node' as const,
    external: [...bundleExternals],
    logLevel: 'silent' as const,
    output: { dir: options.outDir, entryFileNames: 'tui.mjs', format: 'esm' as const, minify: true, codeSplitting: true },
  }
  return build(inMemory ? { ...configuration, write: false } : configuration)
}
