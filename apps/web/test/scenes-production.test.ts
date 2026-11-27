import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { measureWeb } from '../src/bundle-size.ts'

/**
 * The scene tooling is development-only (`tooling/ui-scenes`, plans/sandbox.md §4.9): a plugin's `ui/scenes.ts` and the
 * fake kernel answer tests, the showcase and the screenshot runner, never a person's browser. This is the explicit check
 * the plan asks for, next to the bundle budget: no production chunk — lazy ones included, since an island's `load` is a
 * dynamic import a chunk holds all the same — renders a module of the tooling or a declaration.
 *
 * The check reads the modules Vite rendered, not a string search of the output: a name in a comment or a source map is
 * not a module in the bundle.
 */

/** A module id of the scene tooling, or of a plugin's declaration. */
const sceneModule = /\/tooling\/ui-scenes\/|\/plugins\/[^/]+\/ui\/scenes\.ts$/u

const modulesByChunk = (measured: Effect.Success<ReturnType<typeof measureWeb>>) =>
  measured.chunks.flatMap(chunk => chunk.modules.map(module => `${chunk.fileName} <- ${module.id}`))

describe('the production bundle holds no scene tooling', () => {
  it.effect(
    'no chunk, initial or lazy, renders tooling/ui-scenes or a plugin scene declaration',
    () =>
      Effect.gen(function* () {
        const measured = yield* measureWeb()
        assert.isAbove(measured.chunks.length, 0, 'the build produced chunks to scan')
        assert.deepStrictEqual(
          modulesByChunk(measured).filter(line => sceneModule.test(line)),
          [],
          'the scene tooling reached the production bundle: import it from tests only',
        )
      }),
    30_000,
  )
})
