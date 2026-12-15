import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { exposureOf } from '../src/index.ts'

const declared = (id: string, exposure: ReadonlyArray<'default' | 'ui' | 'admin' | 'guest'> | undefined) =>
  defineOperation({ id, kind: 'query', input: Schema.Struct({}), output: Schema.Struct({}), ...(exposure === undefined ? {} : { exposure }) })

/**
 * A group is what the loaded operations declare, so a third-party plugin joins an audience from its own contract, with
 * no list in the runtime to edit, and leaves it when it is unloaded.
 */
describe('exposureOf', () => {
  const operations = [declared('fixture.read', ['default', 'guest']), declared('fixture.write', ['admin']), declared('fixture.seam', undefined)]

  it('expands a group to the loaded operations that declare its audience', () => {
    assert.include(exposureOf({ expose: ['@default'], operations }), 'fixture.read')
    assert.include(exposureOf({ expose: ['@guest'], operations }), 'fixture.read')
    assert.include(exposureOf({ expose: ['@admin'], operations }), 'fixture.write')
    assert.notInclude(exposureOf({ expose: ['@default', '@ui', '@admin', '@guest'], operations }), 'fixture.seam')
  })

  it('serves an operation nobody loads to no group, and keeps a literal id as it is', () => {
    assert.notInclude(exposureOf({ expose: ['@default'], operations: [] }), 'fixture.read')
    assert.deepStrictEqual(exposureOf({ expose: ['fixture.seam'], operations }), ['fixture.seam'])
    assert.deepStrictEqual(exposureOf({ expose: ['@tools'], operations }), [])
  })
})
