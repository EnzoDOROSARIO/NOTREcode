import { assert, describe, it } from '@effect/vitest'
import { CompositionGuards } from '../guards.ts'
import { expectFrozen } from './frozen-guard.ts'

describe('apps reach plugins only through the kernel (G1, G2)', () => {
  it('reads string literals but import sources, so a specifier counts once as an import and once as a string', () => {
    const text = [
      "import { runsList } from '@notrecode/runs/contracts'",
      "const loader = () => import('@notrecode/runs')",
      "export * from '@notrecode/runs/settings'",
      "kernel.invokeById('starters.list')",
      'const label = `drafts.get`',
    ].join('\n')
    assert.deepStrictEqual(CompositionGuards.stringLiterals({ path: 'apps/web/src/x.ts', text }), ['starters.list'])
  })

  // reason: parses every apps/*/src file, which a loaded landing host slows further
  it.effect('G1: no app source imports a plugin package by value beyond the frozen count', () => expectFrozen('apps-no-plugin'), 60_000)

  // reason: parses every apps/*/src file and every plugin's operation ids
  it.effect(
    'G2: no app source names a plugin package or operation id as a string beyond the frozen count',
    () => expectFrozen('apps-no-plugin-literals'),
    60_000,
  )
})
