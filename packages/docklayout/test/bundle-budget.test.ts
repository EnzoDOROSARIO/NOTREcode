import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { eagerGzip, layoutBudgets, measureLayout } from './bundle-size.ts'

describe('layout bundle', () => {
  // A real Vite build of the package takes a few seconds on a loaded machine.
  it.effect(
    'keeps what a shell imports at boot under budget, the key map, DOM reads and preset calls lazy, and the v1 API out',
    () =>
      Effect.gen(function* () {
        const chunks = yield* measureLayout({ entry: `${import.meta.dirname}/bundle-entry.ts` })
        const eager = chunks.filter(chunk => chunk.eager)
        expect(yield* eagerGzip(chunks), JSON.stringify(eager.map(chunk => chunk.modules))).toBeLessThan(layoutBudgets.eagerGzipBytes)
        const eagerModules = eager.flatMap(chunk => chunk.modules)
        for (const lazyOnly of ['src/keys.ts', 'src/dom.ts', 'src/preset-calls.ts', 'src/contracts.ts']) expect(eagerModules, lazyOnly).not.toContain(lazyOnly)
        // The v1 plugin UI API is Foldkit's: only the page's lazily loaded v1 host reaches it, never what a shell boots.
        expect(chunks.flatMap(chunk => chunk.modules)).not.toContain('src/v1.ts')
        for (const chunk of chunks) expect(chunk.code, chunk.fileName).not.toMatch(/from\s*["']foldkit/u)
      }),
    30_000,
  )
})
