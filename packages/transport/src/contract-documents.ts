import { type SchemaAST, SchemaRepresentation } from 'effect'

/** No `$id`: the language host rebuilds these documents, and Effect's importer resolves `$defs` only at the root. */
export const standaloneDocument = (canonical: SchemaAST.AST) => {
  const document = SchemaRepresentation.toJsonSchemaDocument(SchemaRepresentation.toRepresentation(canonical))
  const definitions = Object.keys(document.definitions).length > 0 ? { $defs: document.definitions } : {}
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema, ...definitions }
}
