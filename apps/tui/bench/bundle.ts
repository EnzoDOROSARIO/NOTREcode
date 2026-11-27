/**
 * The TUI bundle `mao` ships and `bench/startup.ts --bundle` measures: one minified rolldown bundle for Node.
 *
 * The externals are the shared list (`tooling/build-externals.ts`): `@number0/iroh`'s `index.js` requires the
 * platform package whose `main` is a `.node` prebuild, and rolldown stops on those bytes with
 * `UNLOADABLE_DEPENDENCY ... stream did not contain valid UTF-8`. Keeping the addon out leaves the dynamic import as a
 * runtime specifier, which `carrier-iroh` reports as `IrohUnavailable` on a machine without the binding.
 * `test/bundle.system.test.ts` builds through this function, so the bench cannot drift from what it proves.
 */
import { build } from 'rolldown'
import { bundleExternals } from '../../../tooling/build-externals.ts'

export const bundleTui = (options: { readonly entry: string; readonly outDir: string }) =>
  build({
    input: options.entry,
    platform: 'node',
    external: [...bundleExternals],
    logLevel: 'silent',
    output: { dir: options.outDir, entryFileNames: 'tui.mjs', format: 'esm', minify: true, codeSplitting: true },
  })
