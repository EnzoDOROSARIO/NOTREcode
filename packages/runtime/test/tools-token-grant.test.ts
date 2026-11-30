import { assert, it } from '@effect/vitest'
import { adminOperations } from '../src/exposure.ts'
import { grantOf } from '../src/server.ts'

it('a @tools grant drops every admin operation', () => {
  const granted = grantOf({ expose: new Set(), tools: true, exposedTools: new Set([...adminOperations, 'threads.list']) })
  assert.deepStrictEqual(granted, new Set(['threads.list']))
})
