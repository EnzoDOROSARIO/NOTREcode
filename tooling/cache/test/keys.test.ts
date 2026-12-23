import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { defaultSignerName, enrollKey, generateMachineKey, readSignerFile, signerOf, trustedKeysJson, writeSignerFile } from '../keys.ts'
import { type Entry, Stores, type TrustedKeys } from '../store.ts'

/**
 * Per-machine signing keys, end to end: a key file is written 0600, the public half is enrolled by editing
 * `trusted-keys.json`, and a reader in gate mode (`--trust signed`) accepts an entry only when a listed key signed exactly
 * these bytes. Each refusal below is a case a leaked upload token, a compromised bucket or a pasted signature would try.
 */

const layer = Layer.mergeAll(
  NodeServices.layer,
  layerNode,
  FetchHttpClient.layer,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
)

const entry = (key: string): Entry => ({ version: 1, key, task: 'typecheck', ok: true, millis: 1200, at: '2026-11-29T00:00:00.000Z', log: 'passed' })

describe('per-machine signing keys', () => {
  it.effect('writes a key 0600, enrols only its public half, and refuses to replace a listed name', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'signer.json')
      const generated = yield* generateMachineKey({ name: defaultSignerName({ platform: 'linux', arch: 'x64' }) })
      assert.strictEqual(generated.name, 'linux-x64')
      yield* writeSignerFile({ file, signer: generated })
      const mode = yield* fs.stat(file).pipe(Effect.map(info => info.mode))
      assert.strictEqual(mode & 0o777, 0o600, 'the seed file is owner-only: it is the secret')
      const read = Option.getOrThrow(yield* readSignerFile(file))
      assert.deepStrictEqual(read, generated, 'the key round-trips through its file')

      const second = yield* generateMachineKey({ name: 'another' })
      const kept = yield* Effect.flip(writeSignerFile({ file, signer: second }))
      assert.include('hint' in kept ? kept.hint : '', '--replace', 'the refusal names the flag')
      assert.deepStrictEqual(Option.getOrThrow(yield* readSignerFile(file)), generated, 'the key already there is untouched')
      assert.deepStrictEqual(yield* fs.readDirectory(directory), ['signer.json'], 'and no other seed is left beside it')
      yield* writeSignerFile({ file, signer: second, replace: true })
      assert.deepStrictEqual(Option.getOrThrow(yield* readSignerFile(file)), second)

      const empty: TrustedKeys = { keys: [] }
      const first = enrollKey({ trusted: empty, name: read.name, publicKey: read.publicKey })
      assert.isTrue('changed' in first && first.changed)
      const trusted = 'refused' in first ? empty : first.trusted
      const again = enrollKey({ trusted, name: generated.name, publicKey: generated.publicKey })
      assert.isFalse('changed' in again && again.changed, 'enrolling the same key twice changes nothing')
      const other = yield* generateMachineKey({ name: 'm1' })
      const replaced = enrollKey({ trusted, name: generated.name, publicKey: other.publicKey })
      assert.isTrue('refused' in replaced, 'a listed machine name cannot be silently re-keyed')
      assert.notInclude(trustedKeysJson(trusted), generated.seed, 'the enrolled file never holds a seed')
    }).pipe(Effect.provide(layer)),
  )

  it.effect('refuses a stranger key, a signature moved to another key, and an unsigned local entry in gate mode', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const stranger = yield* generateMachineKey({ name: 'stranger' })
      const mine = yield* generateMachineKey({ name: 'wsl-box' })
      const trusted: TrustedKeys = { keys: [{ name: mine.name, publicKey: mine.publicKey }] }
      const directory = yield* fs.makeTempDirectoryScoped()
      const local = Stores.localStore(directory)
      const key = 'd'.repeat(64)

      const unsigned = entry(key)
      yield* local.put(unsigned)
      assert.isTrue(Option.isSome(yield* Stores.lookup({ stores: [local], key, trust: 'any', trusted })), 'an unsigned local entry serves the inner loop')
      assert.isTrue(Option.isNone(yield* Stores.lookup({ stores: [local], key, trust: 'signed', trusted })), 'gate mode refuses an unsigned local entry')

      const signed = yield* Stores.sign({ entry: unsigned, signer: signerOf(mine) })
      yield* local.put(signed)
      assert.isTrue(Option.isSome(yield* Stores.lookup({ stores: [local], key, trust: 'signed', trusted })), 'an enrolled key signs a pass a gate accepts')

      // A stranger signs under its own name: not listed, so refused even though the bytes are intact.
      yield* local.put(yield* Stores.sign({ entry: unsigned, signer: signerOf(stranger) }))
      assert.isTrue(Option.isNone(yield* Stores.lookup({ stores: [local], key, trust: 'signed', trusted })), 'a key not in trusted-keys.json is refused')

      // The stranger signs under the trusted machine's NAME: the name is inside the signed bytes, so the signature does not
      // verify against the listed public key.
      yield* local.put({ ...(yield* Stores.sign({ entry: unsigned, signer: signerOf(stranger) })), signer: mine.name })
      assert.isTrue(Option.isNone(yield* Stores.lookup({ stores: [local], key, trust: 'signed', trusted })), 'a signature cannot be moved to another key')

      // A signature moved onto another entry is refused too: the key is part of the signed bytes.
      const elsewhere = { ...signed, key: 'e'.repeat(64) }
      yield* local.put(elsewhere)
      assert.isTrue(Option.isNone(yield* Stores.lookup({ stores: [local], key: elsewhere.key, trust: 'signed', trusted })))
    }).pipe(Effect.provide(layer)),
  )

  it.effect('backfills a trusted remote hit locally and never takes an unsigned remote entry in gate mode', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const mine = yield* generateMachineKey({ name: 'm1' })
      const trusted: TrustedKeys = { keys: [{ name: mine.name, publicKey: mine.publicKey }] }
      const remote = Stores.localStore(yield* fs.makeTempDirectoryScoped())
      const local = Stores.localStore(yield* fs.makeTempDirectoryScoped())
      const key = 'f'.repeat(64)
      yield* remote.put(yield* Stores.sign({ entry: entry(key), signer: signerOf(mine) }))
      const found = Option.getOrThrow(yield* Stores.lookup({ stores: [local, remote], key, trust: 'signed', trusted }))
      assert.strictEqual(found.from, remote.name)
      assert.isTrue(Option.isSome(yield* local.get(key)), 'a trusted remote hit backfills the local store')

      const unsignedKey = '0'.repeat(64)
      yield* remote.put(entry(unsignedKey))
      assert.isTrue(
        Option.isNone(yield* Stores.lookup({ stores: [local, remote], key: unsignedKey, trust: 'signed', trusted })),
        'a gate never takes an unsigned remote entry',
      )
    }).pipe(Effect.provide(layer)),
  )
})
