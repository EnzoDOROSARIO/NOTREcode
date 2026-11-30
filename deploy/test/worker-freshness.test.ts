import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ensureWorker } from '../src/build-worker.ts'

/**
 * `plans/17-verification-debt.md` D3's follow-through: the local workerd bundle is reused only when the code it was built
 * from is unchanged. A checkout restores timestamps, so a source file can be edited to another string of the same length
 * and get its old mtime back: a size-and-mtime check then reuses stale code, and the bundle keeps the literal the file no
 * longer holds.
 *
 * The graph is the smallest one that shows it: a rolldown bundle of an entry module that imports a literal from a second
 * module (`fixtures/worker-freshness/README.md` describes both). Everything is written into a scratch directory, so no
 * case touches `deploy/dist` or its manifest.
 */

/** The two markers the fixture writes: equal byte length, so only the content tells them apart. */
const [primed, edited] = ['LABEL_ONE', 'LABEL_TWO']

/**
 * The timestamp the case gives the edited module, before and after the edit: a checkout restores exactly this, and the
 * two writes go through the same platform `utimes` conversion, so the double reads back byte for byte.
 */
const restoredStamp = new Date('2020-01-01T00:00:00.000Z')

interface Fixture {
  readonly entry: string
  readonly label: string
  readonly file: string
  readonly manifest: string
}

/** Writes the fixture graph into `directory`: an entry module re-exporting one literal from a second module. */
const fixture = (directory: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return {
      entry: path.join(directory, 'entry.ts'),
      label: path.join(directory, 'label.ts'),
      file: path.join(directory, 'worker.js'),
      manifest: path.join(directory, 'worker.inputs.json'),
    } satisfies Fixture
  })

/** The literal the imported module holds: the one byte the bundle's content depends on. */
const label = (value: string) => `export const label = '${value}'\n`

const mtimeMs = (info: FileSystem.File.Info) =>
  Option.getOrElse(
    Option.map(info.mtime, date => date.getTime()),
    () => 0,
  )

describe('worker freshness', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'rebuilds when an input changes although its size and restored mtime do not',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-freshness-' })
          const scratch = yield* fixture(directory)
          const where = { ...scratch, minify: false }

          yield* fs.writeFileString(scratch.entry, `import { label } from './label.ts'\nexport const name = label\n`)
          yield* fs.writeFileString(scratch.label, label(primed))
          yield* fs.utimes(scratch.label, restoredStamp, restoredStamp)

          const first = yield* ensureWorker(where)
          assert.isFalse(first.reused, 'the first ensure builds the bundle')
          assert.strictEqual(first.path, scratch.file)
          assert.isAbove(first.bytes, 0)
          assert.include(yield* fs.readFileString(scratch.file), primed)

          const warm = yield* ensureWorker(where)
          assert.isTrue(warm.reused, 'an ensure with no edit reuses the bundle it just built')
          assert.strictEqual(warm.milliseconds, 0)
          assert.strictEqual(warm.bytes, first.bytes)

          // A checkout-restored timestamp: the edit keeps the file's byte length and gets its old mtime back, which is
          // the whole case. Anything that decides freshness from `stat` sees an unchanged input here.
          const before = yield* fs.stat(scratch.label)
          yield* fs.writeFileString(scratch.label, label(edited))
          const afterEdit = yield* fs.stat(scratch.label)
          assert.strictEqual(afterEdit.size, before.size, 'the edit keeps the byte length')
          yield* fs.utimes(scratch.label, restoredStamp, restoredStamp)
          const restored = yield* fs.stat(scratch.label)
          assert.strictEqual(restored.size, before.size)
          assert.strictEqual(mtimeMs(restored), mtimeMs(before), 'the timestamp is restored exactly')

          const rebuilt = yield* ensureWorker(where)
          assert.isFalse(rebuilt.reused, 'a restored timestamp must not reuse the bundle the edit made stale')
          const source = yield* fs.readFileString(scratch.file)
          assert.include(source, edited, 'the rebuilt bundle carries the literal the module now holds')
          assert.notInclude(source, primed, 'and not the one it held before the edit')

          // The bundle's own content is an input too: a bundle that differs from the one the manifest recorded is not
          // reused, whatever the sources say.
          yield* fs.writeFileString(scratch.file, '// not the bundle any build wrote\n')
          const repaired = yield* ensureWorker(where)
          assert.isFalse(repaired.reused, 'a bundle whose content the manifest does not record is rebuilt')
          assert.include(yield* fs.readFileString(scratch.file), edited)
        }),
      // Justified: four rolldown builds of a two-module graph, each a native binary start plus the bundle write.
      20_000,
    )
  })
})
