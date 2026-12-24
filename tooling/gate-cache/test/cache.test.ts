import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { GateCache } from '../cache.ts'

/** A scratch tree with the files a test names: `{ 'plugins/a/src/x.ts': 'export const x = 1' }`. */
const tree = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-gate-cache-' })
    for (const [relative, text] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, relative)), { recursive: true })
      yield* fs.writeFileString(path.join(root, relative), text)
    }

    return root
  })

describe('gate cache inputs', () => {
  it.effect('fails closed when input metadata cannot be read', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      yield* fs.symlink(path.join(root, 'missing'), path.join(root, 'plugins/a/src/broken.ts'))
      const result = yield* Effect.flip(GateCache.fingerprint({ root, globs: ['plugins/**/*.ts'] }))
      assert.strictEqual(result._tag, 'GateCacheFailure')
      assert.include(result.message, 'broken.ts')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('selects `**` across directories and `*` within one segment', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'plugins/a/src/x.ts': 'x',
        'plugins/a/test/y.ts': 'y',
        'plugins/a/package.json': '{}',
        'plugins/b/src/z.ts': 'z',
      })
      assert.deepStrictEqual(yield* GateCache.inputsOf({ root, globs: ['plugins/*/src/**/*.ts'] }), ['plugins/a/src/x.ts', 'plugins/b/src/z.ts'])
      assert.deepStrictEqual(yield* GateCache.inputsOf({ root, globs: ['plugins/*/*.json'] }), ['plugins/a/package.json'])
      assert.deepStrictEqual(yield* GateCache.inputsOf({ root, globs: ['plugins/a/package.json', 'missing/file.ts'] }), ['plugins/a/package.json'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('skips node_modules, so a dependency install does not change a gate input', () =>
    Effect.gen(function* () {
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x', 'plugins/a/node_modules/dep/index.ts': 'dep' })
      assert.deepStrictEqual(yield* GateCache.inputsOf({ root, globs: ['plugins/**/*.ts'] }), ['plugins/a/src/x.ts'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('skips the ignored build and scratch folders, which a parallel gate creates and deletes mid-walk', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'apps/cli/src/x.ts': 'x',
        'apps/cli/.tmp/bundle-pty-1/dist.next/chunks/call.ts': 'built',
        'apps/cli/dist/main.ts': 'built',
        'apps/cli/dist.next/main.ts': 'built',
      })
      assert.deepStrictEqual(yield* GateCache.inputsOf({ root, globs: ['apps/**/*.ts'] }), ['apps/cli/src/x.ts'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('hashes content, not names: same paths and bytes give the same key, one changed byte does not', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'plugins/a/src/x.ts': 'export const x = 1' })
      const globs = ['plugins/*/src/**/*.ts']
      const first = yield* GateCache.fingerprint({ root, globs })
      assert.strictEqual((yield* GateCache.fingerprint({ root, globs })).key, first.key)
      yield* fs.writeFileString(path.join(root, 'plugins/a/src/x.ts'), 'export const x = 2')
      assert.notStrictEqual((yield* GateCache.fingerprint({ root, globs })).key, first.key, 'a changed input always changes the key')
      yield* fs.writeFileString(path.join(root, 'plugins/a/src/x.ts'), 'export const x = 1')
      assert.strictEqual((yield* GateCache.fingerprint({ root, globs })).key, first.key, 'content is the key, not the write time')
      yield* fs.writeFileString(path.join(root, 'plugins/a/src/added.ts'), 'export const added = 1')
      assert.notStrictEqual((yield* GateCache.fingerprint({ root, globs })).key, first.key, 'a new file is a new input')
      assert.strictEqual((yield* GateCache.fingerprint({ root, globs })).files, 2)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('gate cache shared reads', () => {
  it.effect('gives every gate of a run the key it takes alone, from one reading of the tree', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'package.json': '{}', 'plugins/a/package.json': '{}', 'plugins/a/src/x.ts': 'x', 'plugins/b/src/y.ts': 'y' })
      const gates = [['**/package.json'], ['plugins/*/src/**/*.ts', 'package.json'], ['plugins/b/src/*.ts'], ['plugins/*/package.json']]
      const alone = yield* Effect.forEach(gates, globs => GateCache.fingerprint({ root, globs }))
      const reads = GateCache.reads()
      assert.deepStrictEqual(yield* Effect.forEach(gates, globs => GateCache.fingerprint({ root, globs, reads })), alone)
      // Nothing is read twice: the same reads still answer once the tree is gone, and a new run sees the new tree.
      yield* fs.remove(path.join(root, 'plugins'), { recursive: true })
      const kept = yield* GateCache.fingerprint({ root, globs: ['plugins/*/src/**/*.ts', 'plugins/*/package.json'], reads })
      assert.strictEqual(kept.files, 3)
      assert.strictEqual((yield* GateCache.fingerprint({ root, globs: ['plugins/*/src/**/*.ts'] })).files, 0)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('gate cache skips', () => {
  it.effect('runs once, then reports a hit while the inputs are unchanged', () =>
    Effect.gen(function* () {
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      let runs = 0
      const run = GateCache.runCached({
        scope: { gate: 'probe', root, globs: ['plugins/*/src/**/*.ts'], noCache: false },
        run: Effect.sync(() => (runs += 1)).pipe(Effect.as(true)),
      })
      assert.isFalse((yield* run).cached)
      assert.isTrue((yield* run).cached)
      assert.strictEqual(runs, 1, 'a hit performs no work')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reruns the gate when an input changes, which is the whole point of hashing them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      let runs = 0
      const run = GateCache.runCached({
        scope: { gate: 'probe', root, globs: ['plugins/*/src/**/*.ts'], noCache: false },
        run: Effect.sync(() => runs++).pipe(Effect.as(true)),
      })
      yield* run
      yield* fs.writeFileString(path.join(root, 'plugins/a/src/x.ts'), 'changed')
      assert.isFalse((yield* run).cached)
      assert.strictEqual(runs, 2)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('`--no-cache` always runs, and still records the entry for the next plain run', () =>
    Effect.gen(function* () {
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      let runs = 0
      const gate = { gate: 'probe', root, globs: ['plugins/*/src/**/*.ts'] }
      const run = (noCache: boolean) => GateCache.runCached({ scope: { ...gate, noCache }, run: Effect.sync(() => runs++).pipe(Effect.as(true)) })
      yield* run(true)
      yield* run(true)
      assert.strictEqual(runs, 2)
      assert.isTrue((yield* run(false)).cached)
      assert.strictEqual(runs, 2)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('an input it cannot read is a miss: the gate runs and answers, and nothing is cached', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      yield* fs.symlink(path.join(root, 'missing'), path.join(root, 'plugins/a/src/broken.ts'))
      let runs = 0
      const run = GateCache.runCached({
        scope: { gate: 'probe', root, globs: ['plugins/*/src/**/*.ts'], noCache: false },
        run: Effect.sync(() => (runs += 1)).pipe(Effect.as(true)),
      })
      assert.isFalse((yield* run).cached)
      assert.isFalse((yield* run).cached)
      assert.strictEqual(runs, 2, 'no key could be taken, so no run is ever skipped')
      let computed = 0
      const value = GateCache.value({
        scope: { gate: 'probe value', root, globs: ['plugins/*/src/**/*.ts'], noCache: false },
        always: [],
        schema: Schema.Array(Schema.String),
        compute: () =>
          Effect.sync(() => {
            computed += 1
            return ['a']
          }),
      })
      assert.deepStrictEqual(yield* value, ['a'])
      assert.deepStrictEqual(yield* value, ['a'])
      assert.strictEqual(computed, 2)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('never caches a failed run: a red gate reruns until it is green', () =>
    Effect.gen(function* () {
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      let runs = 0
      let passed = false
      const run = GateCache.runCached({
        scope: { gate: 'probe', root, globs: ['plugins/*/src/**/*.ts'], noCache: false },
        run: Effect.sync(() => {
          runs += 1
          return passed
        }),
      })
      assert.isFalse((yield* run).cached)
      assert.isFalse((yield* run).cached)
      assert.strictEqual(runs, 2, 'the second run is a miss: the first one did not pass')
      passed = true
      assert.isFalse((yield* run).cached)
      assert.isTrue((yield* run).cached)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('gate cache values', () => {
  const Names = Schema.Array(Schema.String)

  it.effect('returns the computed value without computing it again, until an input changes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      let computed = 0
      const cache = { gate: 'registry probe', root, globs: ['plugins/*/src/**/*.ts'], noCache: false }
      const compute = () =>
        Effect.sync(() => {
          computed += 1
          return ['a', 'b']
        })
      assert.deepStrictEqual(yield* GateCache.value({ scope: cache, always: [], schema: Names, compute }), ['a', 'b'])
      assert.deepStrictEqual(yield* GateCache.value({ scope: cache, always: [], schema: Names, compute }), ['a', 'b'])
      assert.strictEqual(computed, 1)
      yield* fs.writeFileString(path.join(root, 'plugins/a/src/x.ts'), 'changed')
      assert.deepStrictEqual(yield* GateCache.value({ scope: cache, always: [], schema: Names, compute }), ['a', 'b'])
      assert.strictEqual(computed, 2, 'a changed input recomputes the value')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads a corrupt cache entry as a miss, never as a wrong value', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree({ 'plugins/a/src/x.ts': 'x' })
      let computed = 0
      const cache = { gate: 'registry probe', root, globs: ['plugins/*/src/**/*.ts'], noCache: false }
      const compute = () =>
        Effect.sync(() => {
          computed += 1
          return ['a']
        })
      yield* GateCache.value({ scope: cache, always: [], schema: Names, compute })
      yield* fs.writeFileString(path.join(root, 'node_modules', '.cache', 'notrecode-gates', 'registry-probe.json'), '{ not json')
      assert.deepStrictEqual(yield* GateCache.value({ scope: cache, always: [], schema: Names, compute }), ['a'])
      assert.strictEqual(computed, 2)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
