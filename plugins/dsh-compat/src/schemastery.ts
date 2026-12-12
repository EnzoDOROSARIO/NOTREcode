import { Option, Schema } from 'effect'

/**
 * Schemastery (`@deepseek-ai/schemastery`, what Cordis `Config` and dshx `defineSettings` use) serializes a schema as a
 * graph: `{ uid, refs: { [id]: node } }`, nodes pointing at each other by id. This turns that graph into the JSON Schema
 * 2020-12 subset Effect imports (`SchemaRepresentation.fromJsonSchemaDocument`), so a DSH plugin's settings become a
 * notrecode config Schema: validated once at import, described on every channel.
 */
const Meta = Schema.Struct({
  default: Schema.optionalKey(Schema.Json),
  description: Schema.optionalKey(Schema.Json),
  min: Schema.optionalKey(Schema.Number),
  max: Schema.optionalKey(Schema.Number),
  required: Schema.optionalKey(Schema.Boolean),
})

const SchemasteryNode = Schema.Struct({
  type: Schema.String,
  meta: Schema.optionalKey(Meta),
  dict: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  inner: Schema.optionalKey(Schema.Number),
  list: Schema.optionalKey(Schema.Array(Schema.Number)),
  value: Schema.optionalKey(Schema.Json),
})
type SchemasteryNode = typeof SchemasteryNode.Type

const SchemasteryGraph = Schema.Struct({ uid: Schema.Number, refs: Schema.Record(Schema.String, SchemasteryNode) })
type SchemasteryGraph = typeof SchemasteryGraph.Type

/** A JSON Schema 2020-12 document: each node type contributes different keywords, so the document stays open. */
interface JsonSchema {
  readonly [key: string]: Schema.Json
}

const scalar = (value: Schema.Json) => value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

/** One node; `seen` breaks reference cycles (a recursive schema becomes `{}` at the repeat). */
const convert = (graph: SchemasteryGraph, id: number, seen: ReadonlySet<number>): JsonSchema => {
  const node: SchemasteryNode | undefined = graph.refs[String(id)]
  if (node === undefined || seen.has(id)) return {}
  const next = new Set([...seen, id])
  const child = (ref: number) => convert(graph, ref, next)
  const meta = node.meta ?? {}
  const annotations: JsonSchema = {
    ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
    ...(meta.default === undefined ? {} : { default: meta.default }),
  }
  const range: JsonSchema = { ...(meta.min === undefined ? {} : { minimum: meta.min }), ...(meta.max === undefined ? {} : { maximum: meta.max }) }
  switch (node.type) {
    case 'string':
      return { type: 'string', ...annotations }
    case 'number':
      return { type: 'number', ...range, ...annotations }
    case 'natural':
      return { type: 'integer', minimum: 0, ...annotations }
    case 'percent':
      return { type: 'number', minimum: 0, maximum: 1, ...annotations }
    case 'boolean':
      return { type: 'boolean', ...annotations }
    case 'const':
      return node.value !== undefined && scalar(node.value) ? { enum: [node.value], ...annotations } : annotations
    case 'array':
      return { type: 'array', ...(node.inner === undefined ? {} : { items: child(node.inner) }), ...annotations }
    case 'dict':
      return { type: 'object', ...(node.inner === undefined ? {} : { additionalProperties: child(node.inner) }), ...annotations }
    case 'object': {
      const entries = Object.entries(node.dict ?? {})
      const required = entries.filter(([, ref]) => graph.refs[String(ref)]?.meta?.required === true).map(([key]) => key)
      return {
        type: 'object',
        properties: Object.fromEntries(entries.map(([key, ref]) => [key, child(ref)])),
        ...(required.length === 0 ? {} : { required }),
        ...annotations,
      }
    }
    case 'union': {
      const members = (node.list ?? []).map(ref => graph.refs[String(ref)])
      const constants = members.flatMap(member => (member?.type === 'const' && member.value !== undefined && scalar(member.value) ? [member.value] : []))
      if (constants.length === members.length && constants.length > 0) return { enum: constants, ...annotations }
      return { anyOf: (node.list ?? []).map(child), ...annotations }
    }
    case 'intersect': {
      const members = (node.list ?? []).map(child)
      const properties = Object.assign({}, ...members.map(member => (typeof member.properties === 'object' ? member.properties : {})))
      return { type: 'object', properties, ...annotations }
    }
    default:
      // any, transform, function, is, tuple…: accepted as any JSON value; the plugin validates its own side.
      return annotations
  }
}

const toJsonSchema = (graph: SchemasteryGraph): JsonSchema => convert(graph, graph.uid, new Set())

const decodeGraph = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(SchemasteryGraph)(value))

/** The top-level keys a settings schema declares, in order. */
const keysOf = (schema: JsonSchema): ReadonlyArray<string> =>
  typeof schema.properties === 'object' && schema.properties !== null && !Array.isArray(schema.properties) ? Object.keys(schema.properties) : []

export const Schemastery = { toJsonSchema, decodeGraph, keysOf }
