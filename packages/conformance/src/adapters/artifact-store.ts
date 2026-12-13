import type { ArtifactStore } from '@notrecode/artifacts'
import { Effect, Option } from 'effect'
import { expect } from './expect.ts'
import { type AdapterCase, type AdapterImplementation, runAdapterSuite } from './run.ts'

type Store = ArtifactStore['Service']

const keyOf = (seed: string) => `sha256:${seed.repeat(64).slice(0, 64)}`
const everyByte = Uint8Array.from({ length: 256 }, (_, index) => index)
const describe = (bytes: Option.Option<Uint8Array>) =>
  Option.match(bytes, { onNone: () => null, onSome: value => ({ length: value.length, sum: value.reduce((total, byte) => total + byte, 0) }) })

/** What `ArtifactStore` promises (plugins/artifacts/src/blob-store.ts): bytes by content key, idempotent writes. */
const artifactStoreCases: ReadonlyArray<AdapterCase<Store>> = [
  {
    name: 'a key never written reads as none',
    run: store => Effect.map(store.read(keyOf('a')), Option.isNone),
  },
  {
    name: 'every byte value reads back unchanged',
    run: store =>
      Effect.gen(function* () {
        yield* store.write(keyOf('b'), everyByte)
        const read = yield* store.read(keyOf('b'))
        yield* expect(Option.isSome(read) && read.value.every((byte, index) => byte === everyByte[index]), 'the bytes read back differ')

        return describe(read)
      }),
  },
  {
    name: 'writing the same key twice is idempotent',
    run: store =>
      Effect.gen(function* () {
        yield* store.write(keyOf('c'), everyByte)
        yield* store.write(keyOf('c'), everyByte)

        return describe(yield* store.read(keyOf('c')))
      }),
  },
  {
    name: 'an empty blob is stored as empty, not as missing',
    run: store =>
      Effect.gen(function* () {
        yield* store.write(keyOf('d'), new Uint8Array())

        return describe(yield* store.read(keyOf('d')))
      }),
  },
  {
    name: 'remove deletes the bytes and removing a missing key succeeds',
    run: store =>
      Effect.gen(function* () {
        yield* store.write(keyOf('e'), everyByte)
        yield* store.remove(keyOf('e'))
        yield* store.remove(keyOf('f'))

        return Option.isNone(yield* store.read(keyOf('e')))
      }),
  },
  {
    name: 'keys are independent',
    run: store =>
      Effect.gen(function* () {
        yield* store.write(keyOf('1'), Uint8Array.of(1))
        yield* store.write(keyOf('2'), Uint8Array.of(2, 2))
        yield* store.remove(keyOf('1'))

        return { first: describe(yield* store.read(keyOf('1'))), second: describe(yield* store.read(keyOf('2'))) }
      }),
  },
]

/** Runs the artifact store suite on each implementation (filesystem, SQLite, R2…). */
export const artifactStoreConformance = <R>(options: { readonly implementations: ReadonlyArray<AdapterImplementation<Store, R>> }) =>
  runAdapterSuite({ suite: 'artifact store', cases: artifactStoreCases, implementations: options.implementations })
