// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import pairRoute from '../src/web/pair-route.ts'

/**
 * The `#pair` page route: it takes the page only for a pairing link in the fragment. Any other fragment (a login link's
 * `#login=`, an anchor) leaves the page to the next route and the shell, with nothing mounted.
 */
const open = (hash: string) =>
  Effect.gen(function* () {
    if (pairRoute._tag !== 'Detached') return yield* Effect.die('the pairing route opens before any connection')
    const container = document.createElement('div')
    const took = yield* pairRoute.open({ container, address: { search: '', hash } })

    return { took, drawn: container.childElementCount }
  })

describe('the pairing page route', () => {
  it.effect('declines a page with no fragment, a login link or an anchor', () =>
    Effect.gen(function* () {
      for (const hash of ['', '#', '#login=code-1', '#section'])
        assert.deepStrictEqual(yield* open(hash), { took: false, drawn: 0 }, `${hash} is not a pairing link`)
    }),
  )
})
