import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { build } from 'rolldown'
import { keepSideEffects } from '../src/bundle.ts'

/**
 * Rolldown asks `keepSideEffects` about every module it meets in a Worker bundle. The answer is ownership: maocode's own
 * packages have no top-level side effects, so marking them side-effect-free lets rolldown drop the exports nothing calls
 * — which is what keeps `@maocode/transport`'s `node:http` barrel out of workerd. Everything else must keep its declared
 * side effects, because dropping a third-party module's top-level code silently changes what the bundle does.
 *
 * Ownership is this checkout's `packages/` and `plugins/`, plus an installed `@maocode/*` package. A directory that
 * merely *names* `packages` or `plugins` — a vendored tree, or a dependency that ships its own `packages/` — is not
 * maocode's.
 */

/** A global the fixture modules append to, so their emitted code needs no import. */
declare global {
  var maocodeBundleKept: Array<string> | undefined
}

/** Third-party ids that carry the directory name: a vendored tree, a dependency shipping its own `packages/`, Windows. */
const thirdParty = [
  '/scratch/vendor/packages/other/init.ts',
  '/scratch/vendor/plugins/other/init.ts',
  'C:\\scratch\\vendor\\packages\\other\\init.ts',
  '/scratch/app/node_modules/some-dependency/packages/inner/init.js',
]

describe('Worker bundle: which modules keep their side effects', () => {
  it.effect('keeps the side effects of a third-party module whose path contains packages/ or plugins/', () =>
    Effect.sync(() => {
      for (const id of thirdParty) assert.isTrue(keepSideEffects(id), `${id} is not maocode's, so its top-level code stays`)
    }),
  )

  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect('retains the top-level code of a vendored packages/ module in the emitted bundle', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-bundle-side-effects-' })
        const write = Effect.fnUntraced(function* (relative: string, source: string) {
          const file = path.join(directory, relative)
          yield* fs.makeDirectory(path.dirname(file), { recursive: true })
          yield* fs.writeFileString(file, source)
          return file
        })

        // Each fixture records itself at import time. The list is a global rather than an export, so nothing in the graph
        // uses the module and only its declared side effects can keep it: absent from the list means rolldown dropped it.
        const vendored = yield* write('vendor/packages/other/init.ts', "globalThis.maocodeBundleKept.push('vendor/packages/other')\n")
        const nested = yield* write(
          'node_modules/some-dependency/packages/inner/init.ts',
          "globalThis.maocodeBundleKept.push('node_modules/some-dependency/packages/inner')\n",
        )
        const entry = yield* write('entry.ts', `import ${JSON.stringify(vendored)}\nimport ${JSON.stringify(nested)}\n`)
        const file = path.join(directory, 'entry.mjs')

        const output = yield* Effect.promise(() =>
          build({
            input: entry,
            platform: 'neutral',
            treeshake: { moduleSideEffects: keepSideEffects },
            output: { file, format: 'esm', codeSplitting: false, minify: false },
            logLevel: 'silent',
          }),
        )
        assert.isDefined(output, 'rolldown reported a build')

        globalThis.maocodeBundleKept = []
        yield* Effect.promise(() => import(file))
        assert.deepStrictEqual(
          globalThis.maocodeBundleKept,
          ['vendor/packages/other', 'node_modules/some-dependency/packages/inner'],
          'both third-party modules ran their top-level code in the emitted bundle',
        )
      }),
    )
  })
})
