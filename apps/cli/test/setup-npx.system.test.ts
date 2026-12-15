import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, Ref } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { FetchHttpClient } from 'effect/http'
import { installSetupBinary, type ReleaseFetcher, runSetup, SetupRelease } from '../src/setup-npx.ts'

/**
 * `npx @notrecode/setup` over a directory shaped like a release: the sums and the asset are read from disk through the same
 * fetcher seam production fills with an HTTPS GET, so the real digest, cache and write paths run, and the asset is a shell
 * script this test wrote, so running it proves the exact argv the release binary receives.
 */

const asset = 'notre-darwin-arm64'

/** The bytes a release asset stands in for: a script that records the argv it was run with, then exits with 3. */
const script = (marker: string) => `#!/bin/sh
printf '%s\\n' "$@" > ${marker}
exit 3
`

const digestOf = (bytes: Uint8Array) =>
  Effect.flatMap(Effect.service(Digest.Digest), digest => digest.digestHex(Digest.sha256, bytes)).pipe(Effect.provide(Digest.layerWebCrypto))

/** A release directory: `SHA256SUMS` plus one asset, counted so a test can prove a cached binary is not fetched again. */
const releaseDirectory = (options: { readonly sums: string; readonly asset?: Uint8Array }) =>
  Effect.gen(function* () {
    const hits = yield* Ref.make(0)

    const fetch: ReleaseFetcher = url =>
      Ref.updateAndGet(hits, count => count + 1).pipe(
        Effect.flatMap(() => {
          const name = url.slice(url.lastIndexOf('/') + 1)
          if (name === 'SHA256SUMS') return Effect.succeed(new TextEncoder().encode(options.sums))
          const bytes = options.asset
          return bytes === undefined ? Effect.die(`the test release has no ${name}`) : Effect.succeed(bytes)
        }),
      )
    return { fetch, hits }
  })

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-setup-npx-' })

  return { fs, path, root, cache: path.join(root, 'cache'), marker: path.join(root, 'argv.txt') }
})

describe('npx @notrecode/setup', () => {
  // Every asset the release workflow uploads has a platform that downloads it: Windows' is the `.exe` the build writes.
  it('names the release asset for each platform the release builds, and none for another', () => {
    assert.deepStrictEqual(
      [
        ['darwin', 'arm64'],
        ['linux', 'x64'],
        ['win32', 'x64'],
        ['win32', 'arm64'],
      ].map(([platform = '', arch = '']) => Option.getOrUndefined(SetupRelease.asset(platform, arch))),
      ['notre-darwin-arm64', 'notre-linux-x64', 'notre-windows-x64.exe', undefined],
    )
  })

  it.effect(
    'downloads the asset its SHA256SUMS lists, caches it by that hash, and runs it as setup --web with its own argv',
    () =>
      Effect.gen(function* () {
        const { fs, path, cache, marker } = yield* scratch
        const bytes = new TextEncoder().encode(script(marker))
        const sha = yield* digestOf(bytes)
        const release = yield* releaseDirectory({ sums: `${sha}  ${asset}\n`, asset: bytes })

        const binary = yield* installSetupBinary({ base: 'https://release.example', asset, cache, fetch: release.fetch })
        assert.strictEqual(binary, path.join(cache, sha, asset))
        assert.strictEqual(new TextDecoder().decode(yield* fs.readFile(binary)), new TextDecoder().decode(bytes))
        assert.strictEqual(yield* Ref.get(release.hits), 2, 'the sums, then the asset')

        // A second run re-reads the sums (they name the hash), then finds the asset in the cache: no second download.
        assert.strictEqual(yield* installSetupBinary({ base: 'https://release.example', asset, cache, fetch: release.fetch }), binary)
        assert.strictEqual(yield* Ref.get(release.hits), 3, 'the sums again, never the asset')

        // What the person gets: the release asset, run as `setup --web` with the arguments they typed, exit code passed on.
        assert.strictEqual(Number(yield* runSetup({ binary, args: ['--port', '0'] })), 3)
        assert.strictEqual(yield* fs.readFileString(marker), 'setup\n--web\n--port\n0\n')
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, Digest.layerWebCrypto))),
    { timeout: 30_000 },
  )

  it.effect(
    'refuses bytes that do not match the sums, an asset the sums do not list, and a release it cannot reach, writing nothing',
    () =>
      Effect.gen(function* () {
        const { fs, path, cache } = yield* scratch
        const honest = new TextEncoder().encode(script(path.join(path.dirname(cache), 'unused.txt')))
        const sha = yield* digestOf(honest)

        const tampered = yield* releaseDirectory({ sums: `${sha}  ${asset}\n`, asset: new TextEncoder().encode('#!/bin/sh\nexit 0\n') })
        const mismatch = yield* installSetupBinary({ base: 'https://release.example', asset, cache, fetch: tampered.fetch }).pipe(Effect.flip)
        assert.include(mismatch.message, `the downloaded ${asset} does not match`)
        assert.isFalse(yield* fs.exists(path.join(cache, sha)), 'nothing was written')

        const unlisted = yield* releaseDirectory({ sums: `${sha}  notre-linux-x64\n`, asset: honest })
        const missingEntry = yield* installSetupBinary({ base: 'https://release.example', asset, cache, fetch: unlisted.fetch }).pipe(Effect.flip)
        assert.strictEqual(missingEntry.message, `SHA256SUMS does not list ${asset}`)

        const malformed = yield* releaseDirectory({ sums: `not-a-hash  ${asset}\n`, asset: honest })
        const bad = yield* installSetupBinary({ base: 'https://release.example', asset, cache, fetch: malformed.fetch }).pipe(Effect.flip)
        assert.include(bad.message, 'not 64 hex characters')

        // The production fetcher: a release it cannot reach fails with the URL, never with an empty body it would hash.
        const unreachable = yield* installSetupBinary({ base: 'http://127.0.0.1:1', asset, cache }).pipe(Effect.flip)
        assert.include(unreachable.message, 'cannot fetch http://127.0.0.1:1/SHA256SUMS')
        assert.include(unreachable.hint, 'network')
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, Digest.layerWebCrypto))),
    { timeout: 30_000 },
  )
})
