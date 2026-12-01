import { assert, describe, it } from '@effect/vitest'
import { generateOperations } from '../src/codegen.ts'

describe('sdk:gen $ref', () => {
  it('resolves a $defs name escaped with ~1, ~0 and percent-encoding', () => {
    const tool = {
      operation: 'refs.get',
      kind: 'query' as const,
      inputSchema: { type: 'object', properties: {}, required: [] },
      outputSchema: {
        $defs: { 'Foo/Bar': { type: 'string' }, 'a~b': { type: 'number' }, 'Two Words': { type: 'boolean' } },
        type: 'object',
        properties: { slash: { $ref: '#/$defs/Foo~1Bar' }, tilde: { $ref: '#/$defs/a~0b' }, spaced: { $ref: '#/$defs/Two%20Words' } },
        required: ['slash', 'tilde', 'spaced'],
      },
    }
    assert.include(generateOperations({ tools: [tool] }), 'readonly output: { readonly slash: string; readonly tilde: number; readonly spaced: boolean }')
  })
})
