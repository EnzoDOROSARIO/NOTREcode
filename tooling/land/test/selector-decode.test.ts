import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Gates } from '../gates.ts'

/**
 * Whether a checkout has the checks selector decides which tests a land runs: `checks.select` when it has one, `vitest
 * related` when it does not. A `package.json` that does not decode answers neither question, so it must fail the gate
 * naming the file — reading it as "no selector" would quietly change what a land runs and say only `related`.
 */

/** A scratch checkout with the files a test names: `{ 'package.json': '{}' }`. */
const tree = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-land-selector-' })
    for (const [relative, text] of Object.entries(files)) {
      yield* fs.writeFileString(path.join(root, relative), text)
    }

    return root
  })

describe('land selector', () => {
  it.effect('reads a checkout that declares the selector as one, and one that declares other scripts as none', () =>
    Effect.gen(function* () {
      const withSelector = yield* tree({ 'package.json': JSON.stringify({ scripts: { 'test:select': 'node tooling/test-select/main.ts' } }) })
      assert.isTrue(yield* Gates.hasSelector(withSelector))
      const without = yield* tree({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }) })
      assert.isFalse(yield* Gates.hasSelector(without))
      const scriptsOnly = yield* tree({ 'package.json': JSON.stringify({ name: 'a fixture' }) })
      assert.isFalse(yield* Gates.hasSelector(scriptsOnly), 'a manifest with no scripts keeps `vitest related`')
      const none = yield* tree({ 'README.md': 'not a checkout' })
      assert.isFalse(yield* Gates.hasSelector(none), 'a fixture repository with no manifest keeps `vitest related`')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('fails a package.json it cannot decode, naming the file, instead of turning the selector off', () =>
    Effect.gen(function* () {
      const root = yield* tree({ 'package.json': JSON.stringify({ scripts: 3 }) })
      const failure = yield* Effect.flip(Gates.hasSelector(root))
      assert.strictEqual(failure._tag, 'GatesFailed')
      assert.include(failure.message, 'package.json')
      assert.include(failure.hint, 'package.json')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
