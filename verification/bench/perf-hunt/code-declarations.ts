/**
 * What `codemode.api` costs when it regenerates its TypeScript declarations, and what a cached generation pays instead.
 *
 *   node verification/bench/perf-hunt/code-declarations.ts [namespaces=10] [operations=4] [runs=20]
 *
 * Builds `namespaces × operations` synthetic unary operations with nested input and output schemas, then times
 * `declarationsFor` and the per-generation `declarationsCache`. The declarations are pure in the operation set of
 * a generation, so a `codemode.api` call per step paid the first number for the same text. JSON line, no timing assertion.
 */
import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { declarationsCache, declarationsFor } from '../../../plugins/codemode/src/declarations.ts'

const namespaces = Number(process.argv[2] ?? 10)
const perNamespace = Number(process.argv[3] ?? 4)
const runs = Number(process.argv[4] ?? 20)

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? 0)
}
const round = (value: number) => Math.round(value * 1000) / 1000

const Item = Schema.Struct({
  id: Schema.String,
  label: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  meta: Schema.Record(Schema.String, Schema.String),
})

const operations = Array.from({ length: namespaces }, (_, namespace) =>
  Array.from({ length: perNamespace }, (_, index) =>
    defineOperation({
      id: `ns${namespace}.op${index}`,
      kind: 'query',
      description: `Operation ${index} of namespace ${namespace}.`,
      input: Schema.Struct({ id: Schema.String, limit: Schema.optionalKey(Schema.Int), filter: Schema.optionalKey(Item) }),
      output: Schema.Struct({ items: Schema.Array(Item), total: Schema.Int }),
    }),
  ),
).flat()

const time = (run: () => void): number => {
  const start = performance.now()
  run()
  return performance.now() - start
}

const fresh: Array<number> = []
for (let run = 0; run < runs; run++) fresh.push(time(() => void declarationsFor(operations)))

const cached = declarationsCache()
const first = time(() => void cached(1, operations))
const cachedSamples: Array<number> = []
for (let run = 0; run < runs * 20; run++) cachedSamples.push(time(() => void cached(1, operations)))

const generated = declarationsFor(operations)
console.log(
  JSON.stringify({
    operations: operations.length,
    declarationChars: generated.text.length,
    medianMsFresh: round(median(fresh)),
    firstMs: round(first),
    medianMsCached: round(median(cachedSamples)),
    cachedCallsPerFresh: Math.round((median(fresh) / Math.max(median(cachedSamples), 0.0001)) * 10) / 10,
  }),
)
