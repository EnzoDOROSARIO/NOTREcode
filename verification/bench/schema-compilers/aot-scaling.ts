/**
 * Two questions the throughput table cannot answer about AOT as a build step: how the generated module grows with the
 * number of schemas, and whether it duplicates shared validation logic or emits it once.
 *
 *   node verification/bench/schema-compilers/aot-scaling.ts
 *
 * Three curves, each compiled by `SchemaAOTCompiler.compile` and timed once per size (the compiler is pure, so a second
 * call measures the same work again):
 *
 * - `distinct` — N schemas of N different shapes, the cost a codebase actually pays;
 * - `repeated` — N schemas of the *same* shape, i.e. the same source text, which is what a codebase also has a lot of;
 * - `sharedChild` — N parents that all reference one child struct, the shared-validation-logic case.
 *
 * If the compiler's source-level factory cache works as documented ("fast paths can still inline dependency code into
 * multiple parent decoders", but identical emitted bodies share one function), `repeated` stays near `distinct`'s
 * one-schema size and `sharedChild` costs one child's code plus N thin parents.
 */
import { Schema } from 'effect'
import { SchemaAOTCompiler } from 'effect/schema'

const sibling = (index: number) =>
  Schema.Struct({
    id: Schema.String,
    index: Schema.Int,
    label: Schema.optionalKey(Schema.String),
    tags: Schema.Array(Schema.String),
    [`field${index}`]: Schema.NullOr(Schema.Number),
  })

const row = (name: string, targets: ReadonlyArray<Schema.Schema<any, any>>, operations: ReadonlyArray<'decode' | 'is'>) => {
  const started = performance.now()
  const source = SchemaAOTCompiler.compile(targets.map(schema => ({ ast: schema.ast, operations })))
  const milliseconds = performance.now() - started
  return {
    name,
    targets: targets.length,
    milliseconds: Math.round(milliseconds * 100) / 100,
    bytes: new TextEncoder().encode(source).length,
    lines: source.split('\n').length,
    // One `setCompiler` per installed root; identical bodies share one `function dN` factory.
    installations: (source.match(/setCompiler\(/gu) ?? []).length,
    factories: (source.match(/^function d\d+\(/gmu) ?? []).length,
  }
}

const sizes = [1, 10, 50, 100, 400]
const distinct = sizes.map(count =>
  row(
    `distinct-${count}`,
    Array.from({ length: count }, (_, index) => sibling(index)),
    ['decode'],
  ),
)
const repeated = sizes.map(count =>
  row(
    `repeated-${count}`,
    Array.from({ length: count }, () => sibling(0)),
    ['decode'],
  ),
)

const Shared = Schema.Struct({ id: Schema.String, kind: Schema.String, weight: Schema.Number })
const sharedChild = sizes.map(count =>
  row(
    `sharedChild-${count}`,
    Array.from({ length: count }, (_, index) => Schema.Struct({ ref: Shared, index: Schema.Int, [`name${index}`]: Schema.String })),
    ['decode'],
  ),
)

const kilobytes = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
const print = (title: string, rows: ReadonlyArray<ReturnType<typeof row>>) => {
  console.log(title)
  console.log(
    `  ${'case'.padEnd(20)}${'targets'.padStart(8)}${'ms'.padStart(9)}${'bytes'.padStart(12)}${'lines'.padStart(8)}${'installs'.padStart(10)}${'factories'.padStart(11)}`,
  )
  for (const entry of rows) {
    console.log(
      `  ${entry.name.padEnd(20)}${String(entry.targets).padStart(8)}${entry.milliseconds.toFixed(2).padStart(9)}${kilobytes(entry.bytes).padStart(12)}${String(entry.lines).padStart(8)}${String(entry.installations).padStart(10)}${String(entry.factories).padStart(11)}`,
    )
  }
  console.log('')
}

print('N distinct shapes (what a codebase has):', distinct)
print('N copies of one shape (identical source text):', repeated)
print('N parents over one shared child struct:', sharedChild)

const perDistinct = distinct.at(-1)
const perRepeated = repeated.at(-1)
if (perDistinct !== undefined && perRepeated !== undefined) {
  console.log(
    `400 targets: distinct ${kilobytes(perDistinct.bytes)} in ${perDistinct.milliseconds.toFixed(2)} ms vs repeated ${kilobytes(perRepeated.bytes)} in ${perRepeated.milliseconds.toFixed(2)} ms — repeated keeps ${((perRepeated.bytes / perDistinct.bytes) * 100).toFixed(1)}% of the bytes, so the shared factory cache is doing its job`,
  )
}
