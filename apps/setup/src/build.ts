import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { build } from 'vite'
import { setupViteConfig } from './vite-config.ts'

/**
 * The setup app's production build: Vite writes dist/, then the catalog projection docs:build generated is copied in
 * as dist/catalog.json, so the page reads its data lazily instead of carrying a catalog in its first chunk.
 *
 * apps/cli/build.ts runs this script before it embeds dist/ in a release binary (apps/cli/setup-assets.ts). A checkout
 * without a generated projection still builds: the page then says the catalog is missing and names docs:build, rather
 * than shipping a page that silently shows no plugins. `--require-catalog` is for the release, which cannot tell a
 * first-time user to run docs:build: a missing projection is then a failed build, never a published page.
 */
const packageDirectory = `${import.meta.dirname}/..`
const repositoryRoot = `${import.meta.dirname}/../../..`

/** A build that refuses to write a dist the release would have to apologize for; the hint is the fix. */
class CatalogRequired extends Schema.TaggedError<CatalogRequired>()('CatalogRequired', { message: Schema.String, hint: Schema.String }) {}

/**
 * A Vite build that threw. `Effect.promise(build)` turned the throw into a defect, which printed a stack and no next
 * step: the compiler's own words and the rerun are what a person can act on.
 */
class SetupBuildFailed extends Schema.TaggedError<SetupBuildFailed>()('SetupBuildFailed', { message: Schema.String, hint: Schema.String }) {}

/** The cause's own line, which is what names the file and the syntax error when Vite refuses a module. */
const said = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

interface BuildOptions {
  /** Fail instead of writing a dist/ that tells the reader to run docs:build. */
  readonly requireCatalog: boolean
  /** The projection to copy in, `--catalog <path>`; the docs build's own output by default. */
  readonly catalog: string
  /** `--out-dir <dir>` builds elsewhere, so a test owns its dist/ while another build rewrites the default one. */
  readonly outDir: string
}

/** The value a `--flag <value>` carries; a flag given without one fails instead of silently meaning nothing. */
const flagValue = (argv: ReadonlyArray<string>, name: string): Effect.Effect<string | undefined, CatalogRequired> => {
  const index = argv.indexOf(name)
  if (index === -1) return Effect.succeed(undefined)
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--'))
    return Effect.fail(new CatalogRequired({ message: `${name} needs a path`, hint: `Pass ${name} <path>, or drop ${name} to use the default.` }))
  return Effect.succeed(value)
}

const buildSetupApp = Effect.fn('setup app build')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const argv = yield* (yield* Stdio.Stdio).args
  const outDirFlag = yield* flagValue(argv, '--out-dir')
  const catalogFlag = yield* flagValue(argv, '--catalog')
  const options: BuildOptions = {
    requireCatalog: argv.includes('--require-catalog'),
    catalog: catalogFlag === undefined ? path.join(repositoryRoot, 'docs', 'site', 'src', 'generated', 'catalog-projection.json') : path.resolve(catalogFlag),
    outDir: outDirFlag === undefined ? path.join(packageDirectory, 'dist') : path.resolve(outDirFlag),
  }
  // The release refuses before Vite writes anything, so a failed job leaves no half-shippable dist/ behind it.
  const hasCatalog = yield* fs.exists(options.catalog)
  if (options.requireCatalog && !hasCatalog)
    return yield* new CatalogRequired({
      message: `the release build needs the catalog projection, and ${path.relative(repositoryRoot, options.catalog)} is missing`,
      hint: 'Run node --run docs:build to generate docs/site/src/generated/catalog-projection.json, then rerun this build.',
    })
  const config = setupViteConfig({ root: packageDirectory })
  yield* Effect.tryPromise({
    try: () => build({ ...config, build: { ...config.build, outDir: options.outDir, emptyOutDir: true } }),
    catch: cause =>
      new SetupBuildFailed({
        message: `vite did not build the setup app (${said(cause)})`,
        hint: 'Fix what the build reported, then rerun the build: node --run build in apps/setup, or mao build for the release.',
      }),
  })
  if (hasCatalog) {
    yield* fs.copy(options.catalog, path.join(options.outDir, 'catalog.json'))
    yield* Console.log(`setup app: ${path.basename(options.outDir)}/ built, with catalog.json from the docs projection`)
    return
  }
  yield* Console.log(`setup app: ${path.basename(options.outDir)}/ built without a catalog (run node --run docs:build, then rebuild, to include it)`)
})

if (import.meta.main)
  buildSetupApp().pipe(
    Effect.tapErrorTag('CatalogRequired', error => Console.error(`hint: ${error.hint}`)),
    Effect.tapErrorTag('SetupBuildFailed', error => Console.error(`hint: ${error.hint}`)),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  )
