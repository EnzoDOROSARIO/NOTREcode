import { assert, describe, it } from '@effect/vitest'
import type { Schema } from 'effect'
import type { WhereClause } from '../src/contracts.ts'
import { Template } from '../src/template.ts'

type Json = typeof Schema.Json.Type

const event: Json = { key: null, subject: null, summary: 's', data: { pr: { state: 'open', number: 3 } } }

const check = (clauses: ReadonlyArray<WhereClause>) => Template.matchesAll(clauses, event)

describe('where: structural JSON comparison', () => {
  it('equals holds for a nested object with reordered keys', () => {
    assert.deepStrictEqual(check([{ path: 'data.pr', equals: { number: 3, state: 'open' } }]), { ok: true, failed: null })
    assert.deepStrictEqual(check([{ path: 'data.pr', in: [{ number: 3, state: 'open' }] }]), { ok: true, failed: null })
  })
})
