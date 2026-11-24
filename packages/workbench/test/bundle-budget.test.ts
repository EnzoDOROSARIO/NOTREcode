import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { eagerGzip, measureWorkbench, workbenchBudgets } from './bundle-size.ts'

describe('workbench bundle', () => {
  // A real Vite build of the package takes a few seconds on a loaded machine.
  it.effect(
    'keeps the eager declaration small and the layout code, gesture machine and view in the lazy body',
    () =>
      Effect.gen(function* () {
        const chunks = yield* measureWorkbench({ entry: `${import.meta.dirname}/bundle-entry.ts` })
        const eager = chunks.filter(chunk => chunk.eager)
        const lazy = chunks.filter(chunk => !chunk.eager)
        const eagerBytes = yield* eagerGzip(chunks)
        const body = lazy.find(chunk => chunk.modules.includes('src/body.ts'))
        expect(eagerBytes, JSON.stringify(eager.map(chunk => chunk.modules))).toBeLessThan(workbenchBudgets.eagerGzipBytes)
        expect(body?.gzipBytes ?? Infinity).toBeLessThan(workbenchBudgets.bodyGzipBytes)
        const eagerModules = eager.flatMap(chunk => chunk.modules)
        for (const lazyOnly of ['src/body.ts', 'src/update.ts', 'src/view.ts', 'src/gesture.ts', 'src/layout/ops.ts', 'src/dom.ts', 'src/contracts.ts'])
          expect(eagerModules, lazyOnly).not.toContain(lazyOnly)
      }),
    30_000,
  )
})
