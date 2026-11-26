import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, makeKernel, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { draftsCreate, draftsList } from '../src/contracts.ts'
import { DraftDocuments, draftsPlugin } from '../src/index.ts'

/** A fresh SQLite file per test, scoped to the test that created it. */
const temporaryDatabaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'drafts.db')
}).pipe(Effect.provide(NodeServices.layer))

const database = Layer.unwrap(Effect.map(temporaryDatabaseFile, (filename: string) => node({ filename })))

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

describe('the CRDT loads lazily', () => {
  it.effect('a drafts kernel evaluates no Yjs until an operation needs a document', () =>
    Effect.gen(function* () {
      // Test files share one module graph, so a file another worker already ran may have evaluated Yjs: forget it here, or
      // the assertion would depend on the worker's file order instead of on this boot.
      DraftDocuments.forgetLoaded()
      const kernel = yield* makeKernel([draftsPlugin])
      assert.isFalse(DraftDocuments.loaded(), 'the plugin setup creates no CRDT document')

      // A metadata query reads rows only: the boot's drafts path must not pay for Yjs either.
      const listed = yield* kernel.invoke(draftsList, {})
      assert.deepStrictEqual(listed.drafts, [])
      assert.isFalse(DraftDocuments.loaded(), 'drafts.list evaluates no Yjs')

      const created = yield* kernel.invoke(draftsCreate, { text: 'a plan' }).pipe(withInvocation(alice))
      assert.strictEqual(created.text, 'a plan')
      assert.isTrue(DraftDocuments.loaded(), 'the first operation that owns a document evaluates Yjs')
    }).pipe(Effect.provide(database)),
  )

  it.effect('the only static Yjs import is a type import, from one dynamic loader', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(yield* path.fromFileUrl(new URL('../src/', import.meta.url)))
      const files = yield* fs.glob('**/*.ts', { root })
      const sources = yield* Effect.forEach(files, file => Effect.map(fs.readFileString(path.join(root, file)), text => ({ file, text })))
      const staticImports = sources.flatMap(({ file, text }) =>
        Array.from(text.matchAll(/(?:^|\n)(?<line>import [^\n]*from ['"]yjs['"])/gu), match => ({ file, line: match.groups?.line ?? '' })),
      )
      assert.deepStrictEqual(
        staticImports.filter(({ line }) => !line.startsWith('import type ')),
        [],
        'a static value import would evaluate Yjs when the plugin loads, before the first draft operation',
      )
      assert.deepStrictEqual(staticImports.map(({ file }) => file).sort(), ['document.ts', 'plugin.ts', 'store.ts'], 'the CRDT types stay type-only imports')
      const dynamicImports = sources.flatMap(({ file, text }) => Array.from(text.matchAll(/(?<!typeof )import\(['"]yjs['"]\)/gu), () => file))
      assert.deepStrictEqual(dynamicImports, ['document.ts'], 'one cached dynamic import in the CRDT layer')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
