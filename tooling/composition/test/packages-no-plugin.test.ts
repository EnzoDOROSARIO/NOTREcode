import { assert, describe, it } from '@effect/vitest'
import { CompositionGuards } from '../guards.ts'
import { expectFrozen } from './frozen-guard.ts'

describe('packages and plugins depend in one direction (G3, G6)', () => {
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G3: no packages/* manifest depends on a plugin beyond the frozen list', () => expectFrozen('packages-no-plugin'), 60_000)
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G6: no plugin manifest depends on docklayout or a shell app beyond the frozen list', () => expectFrozen('plugin-shell-deps'), 60_000)
})

describe('a library names no plugin operation (G16)', () => {
  // Planted: a call by id, an operation passed by its caller, and an id a comment only mentions. A guard that matched
  // text instead of literals would count the comment, and one that skipped calls by id would count nothing.
  it('counts an id written as a string, never a passed operation or a comment', () => {
    const text = [
      "// 'accounts.list' fills this picker",
      "client.invokeById('models.list', {})",
      'client.invokeById(options.operation, {})',
      "client.invokeById('kit.unknown', {})",
    ].join('\n')
    const values = CompositionGuards.stringLiterals({ path: 'packages/x/src/x.ts', text })
    assert.deepStrictEqual(CompositionGuards.namedOperations({ values, operations: new Set(['models.list', 'accounts.list']) }), ['models.list'])
  })
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G16: no packages/* source names more plugin operations than frozen', () => expectFrozen('packages-no-plugin-operations'), 60_000)
})
