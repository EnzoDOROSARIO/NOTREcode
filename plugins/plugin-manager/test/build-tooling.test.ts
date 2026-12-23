import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, layer } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ImportScan } from '../../../tooling/tree-rules/rules/imports.ts'
import { LandPolicy } from '../src/auto-restart.ts'

/** The scripts that build what an installed server runs: the bundle, and the web UI it embeds. */
const buildScripts = ['apps/cli/build.ts', 'apps/web/src/build.ts']

/** Every repository file `entries` load by path, themselves or through one another. */
const importedFrom = Effect.fn('build import closure')(function* (entries: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../../..')
  const seen = new Set<string>()
  const pending = [...entries]
  while (pending.length > 0) {
    const file = pending.pop() ?? ''
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.[cm]?[jt]sx?$/u.test(file)) continue
    for (const imported of ImportScan.of({ path: file, text: yield* fs.readFileString(path.join(root, file)) }))
      if (!imported.typeOnly && imported.specifier.startsWith('.')) pending.push(path.normalize(path.join(path.dirname(file), imported.specifier)))
  }

  return seen
})

layer(NodeServices.layer)('the tooling an installed build reads', it => {
  describe('restarts the server when it changes', () => {
    it.effect('names every tooling file the build imports, however far down', () =>
      Effect.gen(function* () {
        const tooling = [...(yield* importedFrom(buildScripts))].filter(file => file.startsWith('tooling/')).toSorted()
        // One file imported directly and one reached through another folder: a walk that lost its way finds neither.
        assert.include(tooling, 'tooling/build-externals.ts')
        assert.include(tooling, 'tooling/tree-rules/rules/imports.ts')
        const reaches = yield* Effect.forEach(tooling, file =>
          Effect.map(LandPolicy.reachOf({ files: [file], hot: false, covers: () => Effect.succeed(false) }), reach => ({ file, reach })),
        )
        assert.deepStrictEqual(
          reaches.filter(({ reach }) => reach !== 'restart').map(({ file }) => file),
          [],
          'the build imports these, but a land of one would not restart the server: add its folder to `buildTooling` in plugins/plugin-manager/src/auto-restart.ts',
        )
      }),
    )
  })
})
