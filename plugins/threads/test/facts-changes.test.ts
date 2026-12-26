import { assert, describe, it } from '@effect/vitest'
import { exposureOf } from '@notrecode/runtime-contracts/exposure-groups'
import { threadsFactsChanges, threadsFactsNotify } from '../src/facts-contracts.ts'

describe('the facts change feed', () => {
  it('serves the change signal to a page only, and refuses the internal notify on every exposed group', () => {
    const operations = [threadsFactsChanges, threadsFactsNotify]
    assert.deepStrictEqual(threadsFactsChanges.exposure, ['ui'])
    for (const expose of [['@default'], ['@ui'], ['@admin'], ['@guest'], ['@tools']]) {
      assert.notInclude([...exposureOf({ expose, operations })], threadsFactsNotify.id, `${expose.join()} exposes the internal notify`)
    }
    assert.include([...exposureOf({ expose: ['@ui'], operations })], threadsFactsChanges.id)
    for (const expose of [['@default'], ['@guest']]) {
      assert.notInclude([...exposureOf({ expose, operations })], threadsFactsChanges.id, `${expose.join()} follows a page signal`)
    }
  })
})
