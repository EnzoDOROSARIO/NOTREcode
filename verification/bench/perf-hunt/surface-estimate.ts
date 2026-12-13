/**
 * What `tools.surface` costs: it estimates the tokens of every exposed tool's definition, and a channel calls it per
 * `tools/list` and per palette sync.
 *
 *   node verification/bench/perf-hunt/surface-estimate.ts [tools=533] [calls=200]
 *
 * The estimate is `JSON.stringify(definitions).length / 4` over name, description and input schema. `tools.list` builds
 * a fresh descriptor per call, so `raw` re-serializes all 300 KB; `cached` is `ToolSurfaces.estimateTokens`, which keys
 * one length per input schema (`catalog.ts` holds one document per codec). Both paths take fresh descriptors here, which
 * is the shape the plugin has. JSON line, no timing assertion.
 */
import { Schema } from 'effect'
import { ToolSurfaces } from '../../../plugins/mcp/src/surface.ts'

const tools = Number(process.argv[2] ?? 533)
const calls = Number(process.argv[3] ?? 200)

const inputSchema = Schema.decodeUnknownSync(Schema.Json)(
  Schema.toJsonSchemaDocument(
    Schema.Struct({
      threadId: Schema.String,
      limit: Schema.optionalKey(Schema.Int),
      mode: Schema.Literals(['fast', 'careful']),
      filter: Schema.optionalKey(Schema.Struct({ id: Schema.String, tags: Schema.Array(Schema.String) })),
    }),
  ).schema,
)

const areas = ['backlog', 'reviews', 'budgets', 'usage', 'goals', 'policies', 'references', 'prompts', 'tracing', 'checks']
const source = Array.from({ length: tools }, (_, index) => ({
  operation: `${areas[index % areas.length]}.op${index}`,
  kind: 'query' as const,
  description: `Does the ${index}th thing and describes it at the length a real operation description has. `.repeat(2),
  readOnly: true,
  destructive: false,
  inputSchema,
  outputSchema: { type: 'object' },
}))

/** Fresh descriptors per call, as `tools.list` returns them: only the schema object is shared. */
const descriptors = () => source.map(tool => ({ ...tool }))

const definitionOf = (tool: (typeof source)[number]) => ({ name: tool.operation, description: tool.description, inputSchema: tool.inputSchema })
const raw = () => Math.ceil(JSON.stringify(descriptors().map(definitionOf)).length / 4)

const sample = (run: () => number) => {
  const samples: Array<number> = []
  for (let round = 0; round < 5; round++) {
    const started = performance.now()
    for (let call = 0; call < calls; call++) run()
    samples.push((performance.now() - started) / calls)
  }
  return Math.round(Math.min(...samples) * 1000) / 1000
}

const rawTokens = raw()
const cachedTokens = ToolSurfaces.estimateTokens(descriptors())
console.log(
  JSON.stringify({
    tools,
    definitionBytes: JSON.stringify(source.map(definitionOf)).length,
    rawTokens,
    cachedTokens,
    sameAnswer: rawTokens === cachedTokens,
    rawMsPerCall: sample(raw),
    cachedMsPerCall: sample(() => ToolSurfaces.estimateTokens(descriptors())),
  }),
)
