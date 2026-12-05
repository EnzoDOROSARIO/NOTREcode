import { assert, describe, it } from '@effect/vitest'
import { JsonSchema, Schema, SchemaRepresentation } from 'effect'
import { PageCommands } from '../src/page-commands.ts'

/** What the page does with a command's input contract (`apps/web/src/web/shell-actions.ts`, `inputSchemaOf`). */
const pageReads = (document: Readonly<Record<string, Schema.Json>>) =>
  SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(document), { patterns: 'ignore' }).ast._tag

describe('PageCommands.input', () => {
  it('gives a command that takes no input an object contract the page can read back', () => {
    // Red before: an empty Struct encodes as `{ not: { type: 'null' } }`, which the page refuses, so the command was
    // dropped from the palette and WebMCP without a word (`page.annotations.list`, `page.processes.preview.reload`).
    const empty = PageCommands.input(Schema.Struct({}))
    assert.strictEqual(empty['type'], 'object')
    assert.strictEqual(pageReads(empty), 'Objects')
    assert.strictEqual(pageReads(PageCommands.input(Schema.Struct({ url: Schema.optionalKey(Schema.String) }))), 'Objects')
  })
})
