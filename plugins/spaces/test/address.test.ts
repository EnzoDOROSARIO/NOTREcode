import { assert, describe, it } from '@effect/vitest'
import { Result } from 'effect'
import { type AddressNode, PageAddresses } from '../src/address.ts'

describe('spaces: page addressing', () => {
  it('turns a title into a stable slug, accents folded and unicode kept', () => {
    assert.strictEqual(PageAddresses.slugOf('Launch Plan'), 'launch-plan')
    assert.strictEqual(PageAddresses.slugOf('  Cafés  &  Résumés  '), 'cafes-resumes')
    assert.strictEqual(PageAddresses.slugOf('日本語の計画'), '日本語の計画', 'a non-latin title keeps a readable slug instead of an empty one')
    assert.strictEqual(PageAddresses.slugOf('???'), 'page', 'a title with no letter or digit still has a slug')
    assert.strictEqual(PageAddresses.slugOf('a'.repeat(200)).length, 64, 'a long title is capped so a path stays short')
    assert.strictEqual(PageAddresses.slugOf('Plan v2.1 — risks!'), 'plan-v2-1-risks')
  })

  it('makes a slug unique among its siblings, so two pages can share a title', () => {
    assert.strictEqual(PageAddresses.uniqueSlug('plan', []), 'plan')
    assert.strictEqual(PageAddresses.uniqueSlug('plan', ['plan']), 'plan-2')
    assert.strictEqual(PageAddresses.uniqueSlug('plan', ['plan', 'plan-2']), 'plan-3')
    assert.strictEqual(PageAddresses.uniqueSlug('plan', ['plan-2']), 'plan', 'the base slug is free even when a numbered sibling exists')
  })

  const pages: ReadonlyArray<AddressNode> = [
    { id: '00000000-0000-4000-8000-000000000001', parentId: null, slug: 'plan', title: 'Plan', path: 'launch/plan' },
    { id: '00000000-0000-4000-8000-000000000002', parentId: '00000000-0000-4000-8000-000000000001', slug: 'risks', title: 'Risks', path: 'launch/plan/risks' },
    { id: '00000000-0000-4000-8000-000000000003', parentId: null, slug: 'notes', title: 'Notes', path: 'launch/notes' },
  ]

  it('finds a page by its uuid or its full path, ignoring case and a trailing slash', () => {
    const byId = PageAddresses.resolvePage({ page: '00000000-0000-4000-8000-000000000002', pages })
    assert.isTrue(Result.isSuccess(byId))
    assert.strictEqual(Result.isSuccess(byId) ? byId.success.path : '', 'launch/plan/risks')

    const byPath = PageAddresses.resolvePage({ page: 'launch/plan/risks', pages })
    assert.strictEqual(Result.isSuccess(byPath) ? byPath.success.title : '', 'Risks')

    const sloppy = PageAddresses.resolvePage({ page: 'Launch/Plan/Risks/', pages })
    assert.strictEqual(Result.isSuccess(sloppy) ? sloppy.success.slug : '', 'risks', 'a path typed by a person still resolves')
  })

  it('names the siblings in the hint when a segment is missing', () => {
    const missing = PageAddresses.resolvePage({ page: 'launch/plans', pages })
    assert.isTrue(Result.isFailure(missing))
    if (Result.isFailure(missing)) {
      assert.strictEqual(missing.failure._tag, 'PageNotFound')
      assert.strictEqual(missing.failure.page, 'launch/plans')
      assert.include(missing.failure.hint, 'launch/plan')
      assert.include(missing.failure.hint, 'launch/notes')
      assert.include(missing.failure.hint, 'spaces.page.create', 'the hint gives the recovery path')
    }

    const unknownChild = PageAddresses.resolvePage({ page: 'launch/plan/unknown', pages })
    assert.isTrue(Result.isFailure(unknownChild))
    if (Result.isFailure(unknownChild)) {
      assert.include(unknownChild.failure.hint, 'launch/plan/risks', 'the hint lists the children of the closest page')
      assert.include(unknownChild.failure.hint, 'parent: "launch/plan"')
    }
  })

  it('refuses a path whose space is not the one being read', () => {
    const wrongSpace = PageAddresses.resolvePage({ page: 'other/plan', pages })
    assert.isTrue(Result.isFailure(wrongSpace))
    if (Result.isFailure(wrongSpace)) assert.include(wrongSpace.failure.hint, 'launch/')
  })
})
