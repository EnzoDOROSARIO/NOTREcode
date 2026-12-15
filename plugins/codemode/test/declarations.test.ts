import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { codeApi } from '../src/contracts.ts'
import { declarationsFor } from '../src/declarations.ts'
import { kernelLayer, makeLedger, mathAdd, notesGet, ticker } from './harness.ts'

const Tree = Schema.Struct({
  name: Schema.String,
  children: Schema.Array(Schema.suspend((): Schema.Codec<{ readonly name: string; readonly children: ReadonlyArray<unknown> }> => Tree)),
}).annotate({ identifier: 'Tree' })

const shapes = defineOperation({
  id: 'shapes.describe-all',
  kind: 'query',
  description: 'Exercises the JSON Schema forms: */ in a description stays a comment.',
  input: Schema.Struct({
    kind: Schema.Literals(['circle', 'square']),
    size: Schema.NullOr(Schema.Finite),
    pair: Schema.Tuple([Schema.String, Schema.Int]),
    tags: Schema.Record(Schema.String, Schema.Boolean),
    'odd-key': Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ tree: Tree }),
})

const deleteOperation = defineOperation({
  id: 'delete.item',
  kind: 'mutation',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
})

describe('declarationsFor', () => {
  it('generates one namespace per operation prefix with input and output types', () => {
    const generated = declarationsFor([notesGet, mathAdd, ticker])
    assert.deepStrictEqual(generated.operations, ['math.add', 'notes.get'])
    assert.deepStrictEqual(
      generated.skipped.map(entry => entry.operationId),
      ['ticker.watch'],
    )
    assert.include(generated.text, 'namespace math {')
    assert.include(generated.text, 'type AddInput = {\n      a: number\n      b: number\n    }')
    assert.include(generated.text, '/** Reads a note by name. */\n      get(input: GetInput): Promise<GetOutput>')
    assert.include(generated.text, 'readonly math: Operations.math.Api')
    assert.include(generated.text, 'readonly notes: Operations.notes.Api')
  })

  it('renders unions, nulls, tuples, records, quoted keys, recursive references and keyword namespaces', () => {
    const generated = declarationsFor([shapes, deleteOperation])
    assert.deepStrictEqual(generated.skipped, [])
    assert.include(generated.text, 'kind: "circle" | "square"')
    assert.include(generated.text, 'size: number | null')
    assert.include(generated.text, 'pair: [string, number]')
    assert.include(generated.text, 'tags: {\n        [key: string]: boolean\n      }')
    assert.include(generated.text, '"odd-key"?: string')
    assert.include(generated.text, '"describe-all"(input: DescribeAllInput): Promise<DescribeAllOutput>')
    assert.include(generated.text, 'type DescribeAll_Tree = {')
    assert.include(generated.text, 'children: Array<DescribeAll_Tree>')
    assert.include(generated.text, '*\\/ in a description')
    assert.include(generated.text, 'namespace delete_ {', 'a reserved word gets a suffix as a namespace name')
    assert.include(generated.text, 'readonly delete: Operations.delete_.Api', 'the property keeps the real name')
  })
})

describe('codemode.api', () => {
  it.effect('reuses the declarations a generation already built for the same operations', () =>
    Effect.gen(function* () {
      const ledger = yield* makeLedger
      const program = Effect.gen(function* () {
        const kernel = yield* Kernel
        const first = yield* kernel.invoke(codeApi, { operations: ['math.add'] })
        const again = yield* kernel.invoke(codeApi, { operations: ['math.add'] })
        const other = yield* kernel.invoke(codeApi, { operations: ['math.add', 'notes.get'] })
        assert.strictEqual(again.operations, first.operations, 'the same operation set of one generation is generated once')
        assert.notStrictEqual(other.operations, first.operations, 'a different set is a different declaration')
        assert.strictEqual(again.declarations, first.declarations)
      })
      yield* program.pipe(Effect.provide(kernelLayer({ ledger })))
    }),
  )

  it.effect('lists the unary operations the caller may call and skips streams and code mode itself', () =>
    Effect.gen(function* () {
      const ledger = yield* makeLedger
      const api = yield* Effect.flatMap(Effect.service(Kernel), kernel =>
        kernel.invoke(codeApi, { operations: ['math.add', 'ticker.watch', 'codemode.run'] }),
      ).pipe(Effect.provide(kernelLayer({ ledger })))
      assert.deepStrictEqual(api.operations, ['math.add'])
      assert.deepStrictEqual(
        api.skipped.map(entry => entry.operationId),
        ['ticker.watch', 'codemode.run'],
      )
      assert.include(api.declarations, 'add(input: AddInput): Promise<AddOutput>')
    }),
  )
})

describe('sandbox runner', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('is never imported by the parent: only its path is passed to node', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* path.fromFileUrl(new URL('..', import.meta.url))
        const files = (yield* fs.glob('{src,test}/**/*.ts', { root })).filter(file => !file.endsWith('sandbox-runner.ts'))
        assert.isAbove(files.length, 5)
        const importers = yield* Effect.filter(files, file =>
          Effect.map(fs.readFileString(path.join(root, file)), text => /(?:from\s*|import\s*\(\s*)["'`][^"'`]*sandbox-runner/u.test(text)),
        )
        assert.deepStrictEqual(importers, [])
        const runner = yield* fs.readFileString(path.join(root, 'src/sandbox-runner.ts'))
        assert.notMatch(runner, /^export /mu, 'the runner exports nothing')
      }),
    )
  })
})
