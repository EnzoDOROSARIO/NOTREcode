import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Schema } from 'effect'
import { jsonSchemaOf } from '../src/catalog.ts'
import { toolsList } from '@notrecode/runtime-contracts/exposure'
import { mcpPlugin } from '../src/index.ts'
import { notesAdd, notesPlugin } from './fixtures/notes.ts'
import { services } from './harness.ts'

/**
 * The schema documents of a generation's operations are fixed, and one `tools.list` builds one per exposed operation:
 * a fully enabled installation exposed 533 of them, which cost 18.7 ms per call to rebuild (`verification/bench/perf-hunt/tool-schemas.ts`).
 * A cached document must stay the document the raw path gives, so this asserts identity and value together.
 */
/** What a JSON Schema document says, as the text a caller compares: a `Schema.Json` value, whichever shape it has. */
const sameJson = (schema: Schema.Json) => JSON.stringify(schema)

describe('tool schema cache', () => {
  it('answers the same document object for one codec, without changing what it says', () => {
    const input = Schema.Struct({ text: Schema.String, tags: Schema.optionalKey(Schema.Array(Schema.String)) })
    const first = jsonSchemaOf(input)
    const second = jsonSchemaOf(input)
    assert.strictEqual(second, first, 'one document per codec identity, not one per call')
    // A codec nobody asked about yet is still described on demand, and two schemas stay two documents.
    const other = Schema.Struct({ count: Schema.Int })
    assert.notStrictEqual(jsonSchemaOf(other), first)
    assert.notStrictEqual(sameJson(jsonSchemaOf(other)), sameJson(first))
    // The document still says what the raw path says: the same JSON a fresh build produces.
    const fresh = Schema.decodeUnknownSync(Schema.Json)({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      ...Schema.toJsonSchemaDocument(input).schema,
    })
    assert.strictEqual(sameJson(first), sameJson(fresh))
  })

  it.live('tools.list resolves every exposed tool from the cache on its second call', () =>
    Effect.scoped(
      // One kernel, two listings: the second must serve the first one's documents, byte for byte.
      Effect.gen(function* () {
        const kernel: KernelShape = yield* makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin])
        const before = yield* kernel.invoke(toolsList, {})
        const after = yield* kernel.invoke(toolsList, {})
        assert.deepStrictEqual(
          after.tools.map(tool => tool.operation),
          before.tools.map(tool => tool.operation),
        )
        for (const [index, tool] of after.tools.entries()) {
          const first = before.tools[index]
          assert.strictEqual(tool.inputSchema, first?.inputSchema, `${tool.operation} reuses its input document`)
          assert.strictEqual(tool.outputSchema, first?.outputSchema, `${tool.operation} reuses its output document`)
        }
        // And the document one tool publishes is the one `ops describe` prints.
        const add = after.tools.find(tool => tool.operation === 'notes.add')
        assert.deepStrictEqual(add?.inputSchema, jsonSchemaOf(notesAdd.input))
      }).pipe(Effect.provide(services())),
    ),
  )
})
