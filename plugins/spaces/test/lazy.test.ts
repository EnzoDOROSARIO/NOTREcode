import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { SpaceDocuments } from '../src/index.ts'
import { createPage, createSpace, database, listSpaces, plugins, readPage, writePage } from './harness.ts'

/**
 * Yjs costs ~240 ms in a vitest worker (drafts' measurement), and a boot that only lists spaces or reads a page tree must
 * not pay it. Spaces loads Yjs from one dynamic import, only when it has to compute an edit delta.
 */
describe('spaces: the CRDT loads lazily', () => {
  it.effect('evaluates no Yjs until a page edit needs a delta', () =>
    Effect.gen(function* () {
      // Test files share one module graph, so another file may already have evaluated Yjs: forget it here.
      SpaceDocuments.forgetLoaded()
      const kernel = yield* makeKernel(plugins())
      assert.isFalse(SpaceDocuments.loaded(), 'the plugin setup creates no document')

      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      assert.deepStrictEqual(
        (yield* listSpaces(kernel, {})).spaces.map(space => space.slug),
        ['launch'],
      )
      assert.isFalse(SpaceDocuments.loaded(), 'spaces.list and spaces.create read rows only')

      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Plan\n' })
      const read = yield* readPage(kernel, { page: 'launch/plan' })
      assert.strictEqual(read.text, 'Plan\n')
      assert.isFalse(SpaceDocuments.loaded(), 'creating and reading a body is drafts’ CRDT work, not spaces’')

      yield* writePage(kernel, { page: 'launch/plan', text: 'Plan v2\n', baseVersion: created.version })
      assert.isTrue(SpaceDocuments.loaded(), 'the first text edit evaluates Yjs to compute its delta')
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
        'a static value import would evaluate Yjs when the plugin loads, before the first page edit',
      )
      assert.deepStrictEqual(
        staticImports.map(({ file }) => file).sort(),
        ['apply.ts'],
        'the only module naming Yjs is the delta layer, with a type-only import',
      )
      const dynamicImports = sources.flatMap(({ file, text }) => Array.from(text.matchAll(/(?<!typeof )import\(['"]yjs['"]\)/gu), () => file))
      assert.deepStrictEqual(dynamicImports, ['apply.ts'], 'one cached dynamic import in the delta layer')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
