import { Schema } from 'effect'

/**
 * A plugin's page commands, server side: the input contract its channels decode, from its Effect Schema. Its own
 * module: the JSON Schema encoder it reaches must never load with the page, which imports `./ui.ts`.
 */
const JsonObject = Schema.Record(Schema.String, Schema.Json)

/**
 * A page command's input contract as the JSON Schema `PageCommand.input` holds, from the Effect Schema its plugin
 * declares: the web decodes it back into a Schema, so every channel (palette, WebMCP, replay) validates the same input.
 */
const pageCommandInput = (schema: Schema.Top): Readonly<Record<string, Schema.Json>> => {
  const document = Schema.toJsonSchemaDocument(schema)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return Schema.decodeUnknownSync(JsonObject)({ ...document.schema, ...definitions })
}

export class PageCommands {
  static readonly input = pageCommandInput
}
