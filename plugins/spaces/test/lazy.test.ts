import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { DraftDocuments } from '@notrecode/drafts'

import { Effect, FileSystem, Path } from 'effect'
import { SpaceDocuments } from '../src/index.ts'
import { createPage, createSpace, database, getSpace, listSpaces, plugins, readPage, writePage } from './harness.ts'

/**
 * Yjs costs ~240 ms in a vitest worker (drafts' measurement), and a boot that only lists spaces or reads a page tree must
 * not pay it. Spaces owns no loader of its own any more: the delta primitive is drafts' document backend, and a page
 * edit is the first thing that evaluates Yjs.
 */
describe('spaces: the CRDT loads lazily', () => {
  it.effect('evaluates no Yjs until a page body needs a document', () =>
    Effect.gen(function* () {
      // Test files share one module graph, so another file may already have evaluated Yjs: forget it here.
      DraftDocuments.forgetLoaded()
      const kernel = yield* makeKernelWithBus(plugins())
      assert.isFalse(SpaceDocuments.loaded(), 'the plugin setup creates no document')

      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      assert.deepStrictEqual(
        (yield* listSpaces(kernel, {})).spaces.map(space => space.slug),
        ['launch'],
      )
      yield* getSpace(kernel, 'launch')
      assert.isFalse(SpaceDocuments.loaded(), 'spaces.list and the page tree read rows only')

      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Plan\n' })
      const read = yield* readPage(kernel, { page: 'launch/plan' })
      assert.strictEqual(read.text, 'Plan\n')
      yield* writePage(kernel, { page: 'launch/plan', text: 'Plan v2\n', baseVersion: created.version })
      assert.isTrue(SpaceDocuments.loaded(), 'a page body goes through drafts’ one loader, and this reports it')
    }).pipe(Effect.provide(database)),
  )

  it.effect('shares drafts’ one loader instead of evaluating Yjs itself', () =>
    Effect.gen(function* () {
      DraftDocuments.forgetLoaded()
      assert.isFalse(SpaceDocuments.loaded(), 'neither plugin holds a document before the first one')
      yield* DraftDocuments.load()
      assert.isTrue(SpaceDocuments.loaded(), 'loading the document backend through drafts is the load spaces sees')
      // One evaluation answers both plugins: a second loader would leave the other one cold.
      const crdt = yield* SpaceDocuments.load()
      assert.strictEqual(crdt.delta({ state: 'not base64', current: 'a', after: 'a' })._tag, 'Success', 'identical text needs no state')
    }).pipe(Effect.provide(database)),
  )

  it.effect('imports no Yjs: the delta primitive lives in drafts’ document backend', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(yield* path.fromFileUrl(new URL('../src/', import.meta.url)))
      const files = yield* fs.glob('**/*.ts', { root })
      const sources = yield* Effect.forEach(files, file => Effect.map(fs.readFileString(path.join(root, file)), text => ({ file, text })))
      const staticImports = sources.flatMap(({ file, text }) =>
        Array.from(text.matchAll(/(?:^|\n)(?<line>import [^\n]*from ['"]yjs['"])/gu), match => ({ file, line: match.groups?.line ?? '' })),
      )
      assert.deepStrictEqual(staticImports, [], 'spaces names no Yjs at all; a type import is still a second edge to it')
      const dynamicImports = sources.flatMap(({ file, text }) => Array.from(text.matchAll(/(?<!typeof )import\(['"]yjs['"]\)/gu), () => file))
      assert.deepStrictEqual(dynamicImports, [], 'spaces evaluates no Yjs itself: drafts’ document backend owns that one lazy load')
      const deltaLayer = sources.find(({ file }) => file === 'apply.ts')?.text ?? ''
      assert.include(deltaLayer, "from '@notrecode/drafts/document'", 'the delta comes from the document backend drafts publishes')
      assert.include(deltaLayer, 'DraftDocuments.load', 'and it is drafts’ loader that evaluates Yjs')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
