import { assert, it } from '@effect/vitest'
import { grantOf } from '../src/server.ts'
import { expand } from './distributed-operations.ts'

it('a @tools grant drops every admin operation', () => {
  const granted = grantOf({
    expose: new Set(),
    tools: true,
    exposedTools: new Set([...expand(['@admin']), 'threads.list']),
    admin: new Set(expand(['@admin'])),
  })
  assert.deepStrictEqual(granted, new Set(['threads.list']))
})
