import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { createServer } from 'vite'
import { webViteConfig } from '../src/vite-config.ts'

const root = new URL('..', import.meta.url).pathname

const config = webViteConfig({ root })

/**
 * The dependencies the dev server's optimizer starts with. As configured (`noDiscovery`), that is every
 * `optimizeDeps.include` entry Vite could resolve; with `discover`, Vite's own scanner adds every bare import the page (its
 * lazy chunks included) reaches.
 */
const optimizerDependencies = (options: { readonly discover: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const cacheDir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vite-scan-' })
    const server = yield* Effect.acquireRelease(
      Effect.promise(() =>
        createServer({
          ...config,
          cacheDir,
          optimizeDeps: { ...config.optimizeDeps, noDiscovery: !options.discover },
          server: { middlewareMode: true, ws: false, watch: null },
        }),
      ),
      created => Effect.promise(() => created.close()),
    )
    const optimizer = server.environments.client.depsOptimizer
    if (optimizer === undefined) return yield* Effect.die(new Error('the dev server has no dependency optimizer'))
    yield* Effect.promise(() => optimizer.init())
    yield* Effect.promise(() => optimizer.scanProcessing ?? Promise.resolve())

    return Object.keys({ ...optimizer.metadata.optimized, ...optimizer.metadata.discovered })
  }).pipe(Effect.scoped)

describe('the dev server prebundle', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    // Vite's scan crawls every module the page can import, lazy chunks included: a few seconds on a cold machine.
    it.effect(
      'names every dependency the page imports, so no lazily discovered one re-optimizes it mid-session',
      () =>
        Effect.gen(function* () {
          const include = config.optimizeDeps?.include ?? []
          const discovered = yield* optimizerDependencies({ discover: true })
          // `@notrecode/runs > xstate/persist` names a dependency only a workspace package resolves; the scanner keys it `xstate/persist`.
          const named = include.map(entry => entry.split(' > ').at(-1))
          const missing = discovered.filter(dependency => !dependency.includes(' > ') && !named.includes(dependency))
          assert.deepStrictEqual(missing, [], `add these to optimizeDeps.include in apps/web/src/vite-config.ts: ${missing.join(', ')}`)
          // An entry Vite cannot resolve from apps/web is skipped with a warning, not prebundled.
          const prebundled = yield* optimizerDependencies({ discover: false })
          const unresolved = include.filter(entry => !prebundled.includes(entry))
          assert.deepStrictEqual(unresolved, [], `name these as \`<workspace package> > <dependency>\`: ${unresolved.join(', ')}`)
        }),
      60_000,
    )
  })
})
