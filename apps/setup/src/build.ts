import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path } from 'effect'
import { build } from 'vite'
import { setupViteConfig } from './vite-config.ts'

/**
 * The setup app's production build: Vite writes dist/, then the catalog projection docs:build generated is copied in
 * as dist/catalog.json, so the page reads its data lazily instead of carrying a catalog in its first chunk.
 *
 * apps/cli/build.ts runs this script before it embeds dist/ in a release binary (apps/cli/setup-assets.ts). A checkout
 * without a generated projection still builds: the page then says the catalog is missing and names docs:build, rather
 * than shipping a page that silently shows no plugins.
 */
const packageDirectory = `${import.meta.dirname}/..`
const repositoryRoot = `${import.meta.dirname}/../../..`

const buildSetupApp = Effect.fn('setup app build')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const outDir = path.join(packageDirectory, 'dist')
  const config = setupViteConfig({ root: packageDirectory })
  yield* Effect.promise(() => build({ ...config, build: { ...config.build, outDir, emptyOutDir: true } }))
  const projection = path.join(repositoryRoot, 'docs', 'site', 'src', 'generated', 'catalog-projection.json')
  if (yield* fs.exists(projection)) {
    yield* fs.copy(projection, path.join(outDir, 'catalog.json'))
    yield* Console.log('setup app: dist/ built, with dist/catalog.json from the docs projection')
    return
  }
  yield* Console.log('setup app: dist/ built without a catalog (run node --run docs:build, then rebuild, to include it)')
})

if (import.meta.main) buildSetupApp().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
