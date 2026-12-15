import { assert, describe, it } from '@effect/vitest'
import { cacheKeyOf } from '../layout-key.ts'

const workspace = (directory: string, name: string) => ({ directory, name })

describe('knip cache key', () => {
  it('is the same layout in any order', () => {
    assert.strictEqual(
      cacheKeyOf([workspace('plugins/b', '@fixture/b'), workspace('packages/a', '@fixture/a')]),
      cacheKeyOf([workspace('packages/a', '@fixture/a'), workspace('plugins/b', '@fixture/b')]),
    )
  })

  it('changes when a package moves to another directory', () => {
    assert.notStrictEqual(
      cacheKeyOf([workspace('packages/a', '@fixture/a'), workspace('packages/b', '@fixture/b')]),
      cacheKeyOf([workspace('packages/a', '@fixture/a'), workspace('plugins/b', '@fixture/b')]),
    )
  })

  it('changes when a package keeps its directory under another name', () => {
    assert.notStrictEqual(cacheKeyOf([workspace('packages/b', '@fixture/b')]), cacheKeyOf([workspace('packages/b', '@fixture/renamed')]))
  })

  it('is a sixteen-character hex key', () => {
    assert.match(cacheKeyOf([workspace('packages/a', '@fixture/a')]), /^[0-9a-f]{16}$/)
  })
})
