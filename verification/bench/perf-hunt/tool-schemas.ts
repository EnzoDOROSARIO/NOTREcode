/**
 * What one `tools.list` costs in JSON Schemas: one document per exposed operation, input and output.
 *
 *   node verification/bench/perf-hunt/tool-schemas.ts [operations=533] [calls=20]
 *
 * A fully enabled installation exposes 533 operations (`notre tools --scope all --json` answered 533 on 2026-11-29), and
 * every `tools.list`, `tools.surface`, `tools.describe` and `tools.call` needs their schemas: MCP's own listing, the web
 * palette, an agent's tool catalog. `raw` rebuilds each document per call; `cached` is `jsonSchemaOf`, which holds one
 * document per codec identity. JSON line, no timing assertion.
 */
import { defineOperation } from '@notrecode/kernel/operation'
import { Option, Schema } from 'effect'
import { jsonSchemaOf } from '../../../plugins/mcp/src/catalog.ts'

const operations = Number(process.argv[2] ?? 533)
const calls = Number(process.argv[3] ?? 20)

const Item = Schema.Struct({
  id: Schema.String,
  label: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  meta: Schema.Record(Schema.String, Schema.String),
})
const Input = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int),
  mode: Schema.Literals(['fast', 'careful']),
  filter: Schema.optionalKey(Item),
})
const Output = Schema.Struct({ items: Schema.Array(Item), total: Schema.Int, next: Schema.NullOr(Schema.String) })

const catalog = Array.from({ length: operations }, (_, index) =>
  defineOperation({
    id: `area${index % 20}.op${index}`,
    kind: 'query',
    description: `Operation ${index} of its area, described at the length a real one is.`,
    input: Input,
    output: Output,
  }),
)

const toJson = Schema.decodeUnknownOption(Schema.Json)

/** The same document shape as `jsonSchemaOf`, built every time: what the measured call path paid before the cache. */
const rawSchemaOf = (codec: Schema.Top) => {
  const document = Schema.toJsonSchemaDocument(codec)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return Option.getOrElse(
    toJson({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema, ...definitions }),
    (): typeof Schema.Json.Type => ({}),
  )
}

const descriptors = (schemaOf: (codec: Schema.Top) => Schema.Json) =>
  catalog.map(operation => ({ operation: operation.id, kind: 'query', inputSchema: schemaOf(operation.input), outputSchema: schemaOf(operation.output) }))

/** Both paths alternate within a round: a machine under load skews whichever runs during a spike, so take the best. */
const sample = (run: () => Schema.Json[]) => {
  const samples: Array<number> = []
  for (let round = 0; round < 5; round++) {
    const started = performance.now()
    for (let call = 0; call < calls; call++) run()
    samples.push((performance.now() - started) / calls)
  }
  return Math.min(...samples)
}

const rawMs = sample(() => descriptors(rawSchemaOf))
const cachedMs = sample(() => descriptors(jsonSchemaOf))
// A cache hit must not have changed the document: compare the two paths once, on a codec neither has seen.
const sameDocument = (codec: Schema.Top) => JSON.stringify(rawSchemaOf(codec)) === JSON.stringify(jsonSchemaOf(codec))

console.log(
  JSON.stringify({
    operations,
    calls,
    descriptorBytes: JSON.stringify(descriptors(jsonSchemaOf)).length,
    rawMsPerCall: Math.round(rawMs * 1000) / 1000,
    cachedMsPerCall: Math.round(cachedMs * 1000) / 1000,
    fasterBy: Math.round((rawMs / Math.max(cachedMs, 0.0001)) * 10) / 10,
    sameDocument: sameDocument(Input),
  }),
)
