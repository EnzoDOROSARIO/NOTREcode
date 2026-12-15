import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type SecretBackend, SecretBackendFailure } from '@notrecode/runtime-contracts/secret-backends'
import { Effect, FileSystem, Option, Path, Redacted } from 'effect'
import { fileBackend } from '../src/file.ts'

/** A value no error, name or JSON rendering may contain. */
const sentinel = 'sk-file-store-never-print-91bd'

const write = (backend: SecretBackend, alias: string, value: string) => {
  const set = backend.set
  if (set === undefined) throw new Error('the file store is writable')
  return set({ alias, value: Redacted.make(value) })
}

const drop = (backend: SecretBackend, alias: string) => {
  const remove = backend.remove
  if (remove === undefined) throw new Error('the file store is removable')
  return remove(alias)
}

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-file-store-' })

  return { home, directory: path.join(home, 'secrets'), file: path.join(home, 'secrets', 'store.json') }
})

/** The real file backend over a scratch home, with the platform services it needs. */
const store = Effect.gen(function* () {
  const where = yield* scratch
  const backend = yield* fileBackend({ home: where.home })

  return { backend, ...where }
}).pipe(Effect.provide(NodeServices.layer))

const modeOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const info = yield* fs.stat(file)

    return info.mode & 0o777
  })

describe('the plain file store', () => {
  it.effect('writes store.json 0600 inside a 0700 directory, and reads it back', () =>
    Effect.gen(function* () {
      const { backend, directory, file } = yield* store
      yield* write(backend, 'K', sentinel)
      assert.strictEqual(yield* modeOf(file), 0o600)
      assert.strictEqual(yield* modeOf(directory), 0o700)
      const found = yield* backend.get('K')
      assert.isTrue(Option.isSome(found))
      assert.strictEqual(Redacted.value(Option.getOrThrow(found)), sentinel)
      assert.deepStrictEqual(yield* backend.names, ['K'])
      // Neither the probe, the names nor the value's own rendering carry the secret.
      for (const rendered of [yield* backend.probe, { names: yield* backend.names }, { found }]) assert.notInclude(JSON.stringify(rendered), sentinel)
      assert.isTrue(yield* drop(backend, 'K'))
      assert.deepStrictEqual(yield* backend.names, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a missing store is empty, never an error, so the first key can be stored', () =>
    Effect.gen(function* () {
      const { backend } = yield* store
      assert.deepStrictEqual(yield* backend.names, [])
      assert.isTrue(Option.isNone(yield* backend.get('K')))
      const probe = yield* backend.probe
      assert.deepInclude(probe, { state: 'ready', next: null })
      assert.include(probe.location, 'store.json')
    }),
  )

  it.effect('refuses to read a file looser than 0600, and says how to fix it', () =>
    Effect.gen(function* () {
      const { backend, file } = yield* store
      yield* write(backend, 'K', sentinel)
      const fs = yield* FileSystem.FileSystem
      yield* fs.chmod(file, 0o644)
      const error = yield* Effect.flip(backend.get('K'))
      assert.instanceOf(error, SecretBackendFailure)
      assert.include(error.hint, `chmod 600 ${file}`)
      assert.notInclude(error.message, sentinel)
      // Names fail closed too: an unreadable store never claims to hold nothing.
      assert.instanceOf(yield* Effect.flip(backend.names), SecretBackendFailure)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a value with a line break instead of writing a multi-line document', () =>
    Effect.gen(function* () {
      const { backend } = yield* store
      const error = yield* Effect.flip(write(backend, 'K', 'line-one\nline-two'))
      assert.instanceOf(error, SecretBackendFailure)
      assert.include(error.message, 'line break')
      assert.deepStrictEqual(yield* backend.names, [])
    }),
  )

  it.effect('keeps the other keys when one is replaced or removed', () =>
    Effect.gen(function* () {
      const { backend } = yield* store
      yield* write(backend, 'ONE', 'one')
      yield* write(backend, 'TWO', 'two')
      yield* write(backend, 'ONE', 'one-again')
      assert.deepStrictEqual((yield* backend.names).toSorted(), ['ONE', 'TWO'])
      assert.strictEqual(Redacted.value(Option.getOrThrow(yield* backend.get('ONE'))), 'one-again')
      yield* drop(backend, 'ONE')
      assert.deepStrictEqual(yield* backend.names, ['TWO'])
    }),
  )
})
