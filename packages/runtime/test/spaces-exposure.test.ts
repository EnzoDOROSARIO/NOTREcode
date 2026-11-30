import { assert, describe, it } from '@effect/vitest'
import { adminOperations, clientOperations, exposureOf, guestExposure, guestOperations, toolsExposure, uiOperations } from '../src/index.ts'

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
    assert.deepStrictEqual(spacesIn([...clientOperations]), [...spaces])
    assert.deepStrictEqual(spacesIn([...exposureOf(['@default'])]), [...spaces])
    // The web panel and the CLI reach them through the same group: no spaces read needs a full client token.
    assert.deepStrictEqual(spacesIn([...uiOperations]), [])
  })

  it('keeps deleting a space or a page on @admin, with no client or UI route', () => {
    assert.deepStrictEqual(spacesIn([...adminOperations]), [...removals])
    for (const groups of [['@default'], ['@default', '@ui'], [toolsExposure], [guestExposure]]) {
      for (const operation of removals) assert.notInclude(exposureOf(groups), operation, `${groups.join(' + ')} must be refused ${operation}`)
    }
  })

  it('keeps spaces.scopeOf in no group: the members guard calls it, no channel exposes it', () => {
    const served = exposureOf(['@default', '@ui', '@admin', '@guest', '@tools'])
    assert.notInclude(served, 'spaces.scopeOf')
    for (const operations of [clientOperations, uiOperations, adminOperations, guestOperations]) assert.notInclude([...operations], 'spaces.scopeOf')
  })

  it('gives a guest no spaces operation in v1, and no client route is only a guest route', () => {
    assert.deepStrictEqual(spacesIn([...guestOperations]), [])
    for (const operation of spaces) assert.include(exposureOf(['@default']), operation, `a guest is never the only route to ${operation}`)
  })
})
