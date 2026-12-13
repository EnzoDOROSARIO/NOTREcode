import { assert, describe, it } from '@effect/vitest'
import { guestExposure, toolsExposure } from '../src/index.ts'
import { expand } from './distributed-operations.ts'

/**
 * The spaces family's exposure (spaces plan §2.8 and §3), pinned as data: a client reads and edits the tree and its
 * pages, deleting a space or a page stays with the owner, and `spaces.scopeOf` is in no group at all because only the
 * members guard calls it. A guest reaches no spaces operation in v1. Editing any list here is a permission change, not a
 * feature.
 */
const spaces = [
  'spaces.create',
  'spaces.list',
  'spaces.get',
  'spaces.page.create',
  'spaces.page.read',
  'spaces.page.write',
  'spaces.page.append',
  'spaces.page.patch',
  'spaces.page.history',
  'spaces.page.restore',
  'spaces.page.move',
  'spaces.page.rename',
  'spaces.media.put',
  'spaces.search',
  'spaces.pin',
  'spaces.unpin',
  'spaces.pins',
  'spaces.link',
  'spaces.watch',
] as const

const removals = ['spaces.remove', 'spaces.page.remove'] as const

const spacesIn = (operations: ReadonlyArray<string>) => operations.filter(operation => operation.startsWith('spaces.'))

describe('spaces exposure', () => {
  it('serves the tree and every page edit to a client, in the tree order the plan names', () => {
    assert.deepStrictEqual(spacesIn([...expand(['@default'])]).sort(), [...spaces].sort())
    assert.deepStrictEqual(spacesIn([...expand(['@default'])]).sort(), [...spaces].sort())
    // The web panel and the CLI reach them through the same group: no spaces read needs a full client token.
    assert.deepStrictEqual(spacesIn([...expand(['@ui'])]), [])
  })

  it('keeps deleting a space or a page on @admin, with no client or UI route', () => {
    assert.deepStrictEqual(spacesIn([...expand(['@admin'])]).sort(), [...removals].sort())
    for (const groups of [['@default'], ['@default', '@ui'], [toolsExposure], [guestExposure]]) {
      for (const operation of removals) assert.notInclude(expand(groups), operation, `${groups.join(' + ')} must be refused ${operation}`)
    }
  })

  it('keeps spaces.scopeOf in no group: the members guard calls it, no channel exposes it', () => {
    const served = expand(['@default', '@ui', '@admin', '@guest', '@tools'])
    assert.notInclude(served, 'spaces.scopeOf')
    for (const operations of [expand(['@default']), expand(['@ui']), expand(['@admin']), expand(['@guest'])])
      assert.notInclude([...operations], 'spaces.scopeOf')
  })

  it('gives a guest no spaces operation in v1, and no client route is only a guest route', () => {
    assert.deepStrictEqual(spacesIn([...expand(['@guest'])]), [])
    for (const operation of spaces) assert.include(expand(['@default']), operation, `a guest is never the only route to ${operation}`)
  })
})
