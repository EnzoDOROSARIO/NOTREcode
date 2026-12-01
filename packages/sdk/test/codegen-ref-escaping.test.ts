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

  it('keeps malformed, external, inherited and recursive refs unknown', () => {
    const tool = {
      operation: 'refs.tree',
      kind: 'query' as const,
      inputSchema: { type: 'object', properties: {}, required: [] },
      outputSchema: {
        $defs: { Tree: { type: 'object', properties: { child: { $ref: '#/$defs/Tree' } }, required: [] } },
        type: 'object',
        properties: {
          bad: { $ref: '#/$defs/a~2b' },
          pct: { $ref: '#/$defs/%E0%A4%A' },
          ext: { $ref: 'other.json#/$defs/Foo~1Bar' },
          proto: { $ref: '#/$defs/constructor' },
          tree: { $ref: '#/$defs/Tree' },
        },
        required: ['bad', 'pct', 'ext', 'proto', 'tree'],
      },
    }
    const source = generateOperations({ tools: [tool] })
    for (const unknown of ['readonly bad: unknown', 'readonly pct: unknown', 'readonly ext: unknown', 'readonly proto: unknown'])
      assert.include(source, unknown)
    assert.include(source, 'readonly child?: unknown')
  })
})
