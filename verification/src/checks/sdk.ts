import { rolldown } from 'rolldown'
import { Effect, Path } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'

/**
 * `packages/sdk/README.md`: "A browser (no Node module is imported; the global `WebSocket` is used)" and Open 5 on the
 * augment side. `packages/sdk/test/browser-entry.test.ts` checks the import graph cheaply; this runs a real bundler with
 * the browser condition set over the same entry, which is the only thing that proves the page would load it.
 *
 * The bundle is ~1.0 MB today because the typed namespaces import plugin contract modules whose own imports reach the
 * threads store and the runs machine (no `node:` import among them). The cap says: if that number jumps, look at what
 * new module got in, do not just raise it.
 */
const limitBytes = 1_500_000

/** Big enough for effect and the contracts; the point is that no `node:` builtin is resolved for a page. */
const nodeBuiltin = /(?:from\s*["']node:|require\(\s*["']node:)/u

export const browserBundle: Check = {
  id: 'sdk/browser-bundle',
  title: '`@notrecode/sdk/client` bundles for the browser with no Node builtin',
  cost: 'machine',
  ledger: 'S1',
  requires: {},
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const entry = path.join(context.repoRoot, 'packages', 'sdk', 'src', 'remote.ts')
      const built = yield* Effect.tryPromise({
        try: async () => {
          const bundle = await rolldown({
            input: entry,
            platform: 'browser',
            resolve: { conditionNames: ['browser', 'import', 'module', 'default'] },
            logLevel: 'silent',
          })
          try {
            return await bundle.generate({ format: 'esm' })
          } finally {
            await bundle.close()
          }
        },
        catch: error =>
          new CheckFailure({
            message: `the browser bundle failed: ${error instanceof Error ? error.message : String(error)}`,
            hint: 'Run `node --experimental-…`? No: check the imports the message names — a browser build cannot resolve them.',
          }),
      })
      const [chunk] = built.output
      if (chunk === undefined) return yield* Effect.fail(new CheckFailure({ message: 'the bundler emitted no chunk' }))
      const code = chunk.code
      yield* Checks.requireThat(!nodeBuiltin.test(code), 'the bundle references a `node:` builtin a browser cannot load')
      yield* Checks.requireThat(!/\bprocess\s*\.\s*env\b/u.test(code), 'the bundle reads the Node environment global, which a browser does not have')
      yield* Checks.requireThat(
        code.length <= limitBytes,
        `the bundle is ${Math.round(code.length / 1024)} kB, over the ${Math.round(limitBytes / 1024)} kB cap: a server module leaked in`,
      )

      return Checks.passed(
        `one ${Math.round(code.length / 1024)} kB browser chunk, no node: builtin and no Node environment global`,
        `entry: packages/sdk/src/remote.ts · chunks: ${built.output.length} · bytes: ${code.length}`,
      )
    }),
}
