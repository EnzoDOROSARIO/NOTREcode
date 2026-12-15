import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Path } from 'effect'
import { defaultBackends, namespaceOf } from '../src/backends.ts'

const live = <A, E>(test: Effect.Effect<A, E, NodeServices.NodeServices | FileSystem.FileSystem | Path.Path>) => test.pipe(Effect.provide(NodeServices.layer))

/** The standard home is `$HOME/.notrecode`; every other home is a different namespace, so items never mix. */
const namespaceWith = (home: string, userHome: string) =>
  namespaceOf(home).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: userHome }))))

describe('secret store namespaces', () => {
  it.effect('the standard home keeps `notrecode`; any other home gets `notrecode-<8 hex of sha256>`', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* namespaceWith('/Users/mine/.notrecode', '/Users/mine'), 'notrecode')
      const scratch = yield* namespaceWith('/tmp/notrecode-cli-1234/home', '/Users/mine')
      assert.match(scratch, /^notrecode-[0-9a-f]{8}$/u)
      // The same home always names the same service: a restart reads its own items back.
      assert.strictEqual(yield* namespaceWith('/tmp/notrecode-cli-1234/home', '/Users/mine'), scratch)
      // Another home never does.
      assert.notStrictEqual(yield* namespaceWith('/tmp/notrecode-cli-5678/home', '/Users/mine'), scratch)
    }).pipe(live),
  )
})

describe('the backend list a platform gets', () => {
  const ids = (platform: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-backends-' })
      const backends = yield* defaultBackends({ home, platform })

      return backends.map(backend => ({ id: backend.id, order: backend.order, platforms: backend.platforms, writable: backend.set !== undefined }))
    }).pipe(Effect.scoped, live)

  it.effect('macOS has the keychain then the plain file, both writable', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ids('darwin'), [
        { id: 'keychain', order: 10, platforms: ['darwin'], writable: true },
        { id: 'file', order: 90, platforms: ['darwin', 'linux', 'win32'], writable: true },
      ])
    }),
  )

  it.effect('Linux has the Secret Service then the plain file', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ids('linux'), [
        { id: 'secret-service', order: 10, platforms: ['linux'], writable: true },
        { id: 'file', order: 90, platforms: ['darwin', 'linux', 'win32'], writable: true },
      ])
    }),
  )

  it.effect('Windows gets the Credential Manager row, read-only, and the plain file it can still fall back to', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ids('win32'), [
        { id: 'wincred', order: 10, platforms: ['win32'], writable: false },
        { id: 'file', order: 90, platforms: ['darwin', 'linux', 'win32'], writable: true },
      ])
    }),
  )
})
