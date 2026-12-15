import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Ref, Scope, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess } from 'effect/process'

/**
 * `deploy/install/install.ps1`, driven the way a person runs it: Windows PowerShell against a local server with a
 * release's shape (`cli/latest.txt`, `cli/<version>/SHA256SUMS`, `cli/<version>/notre-windows-x64.exe`). The "binary" is a
 * few known bytes, so what is proven is the installer itself: the checksum refusal, the install, the no-op re-run and the
 * update that steps a running `notre.exe` aside. `-NoPathUpdate` keeps the test's hands off the real user `PATH`.
 *
 * Windows only: the script refuses any other OS, and Windows PowerShell is part of every Windows.
 */

const repoRoot = `${import.meta.dirname}/../..`
const script = `${repoRoot}/deploy/install/install.ps1`
const windows = globalThis.process.platform === 'win32'

const encode = (text: string) => new TextEncoder().encode(text)

const sha256 = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, bytes)
  }).pipe(Effect.provide(Digest.layerWebCrypto))

/** A local server shaped like the release bucket: `cli/latest.txt`, one version directory, one Windows asset. */
const releaseServer = Effect.gen(function* () {
  const asset = yield* Ref.make<Uint8Array>(new Uint8Array())
  const sums = yield* Ref.make('')
  const requests = yield* Ref.make<ReadonlyArray<string>>([])
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        yield* Ref.update(requests, seen => [...seen, request.url])
        const address = yield* HttpServer.addressFormattedWith(formatted => Effect.succeed(formatted))
        if (request.url.endsWith('/cli/latest.txt')) return HttpServerResponse.text(`${address}/cli/0.0.9/\n`)
        if (request.url.endsWith('/SHA256SUMS')) return HttpServerResponse.text(yield* Ref.get(sums))
        if (request.url.endsWith('/notre-windows-x64.exe')) return HttpServerResponse.uint8Array(yield* Ref.get(asset))

        return HttpServerResponse.text('not found', { status: 404 })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  /** Publishes `bytes` as the Windows asset, with `hash` (its own by default) in SHA256SUMS beside the other targets'. */
  const publish = (bytes: Uint8Array, hash?: string) =>
    Effect.gen(function* () {
      const own = hash ?? (yield* sha256(bytes))
      yield* Ref.set(asset, bytes)
      yield* Ref.set(sums, `${'a'.repeat(64)}  notre-linux-x64\n${own}  notre-windows-x64.exe\n`)
    })
  return { baseUrl, publish, requests }
})

/** `powershell.exe -File install.ps1`: no console, the shape of a scripted install. */
const runInstaller = (options: { readonly baseUrl: string; readonly dir: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* ChildProcess.make(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          '-BaseUrl',
          options.baseUrl,
          '-Dir',
          options.dir,
          '-NoSetup',
          '-NoPathUpdate',
        ],
        { stdin: 'ignore', env: { CI: '1' }, extendEnv: true },
      )
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))],
        { concurrency: 'unbounded' },
      )

      return { exitCode: Number(exitCode), output: `${stdout}${stderr}` }
    }),
  )

describe.runIf(windows)('the Windows install one-liner (install.ps1)', () => {
  type TestServices = Layer.Success<typeof NodeServices.layer> | Scope.Scope
  // A real PowerShell start (about a second each) and a few loopback downloads per case.
  const live = (name: string, test: () => Effect.Effect<void, unknown, TestServices>) =>
    it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 60_000)

  live('installs the verified binary, re-runs as a no-op, and steps the old one aside on an update', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-ps1-' }), 'bin')
      const release = yield* releaseServer
      const first = encode('MZ first build')
      yield* release.publish(first)

      const installed = yield* runInstaller({ baseUrl: release.baseUrl, dir })
      assert.strictEqual(installed.exitCode, 0, installed.output)
      assert.include(installed.output, 'installed notre 0.0.9 at')
      assert.include(installed.output, 'next: notre setup --web')
      assert.include(installed.output, 'is not on your PATH', 'the directory is named with the command that adds it, not added')
      assert.deepStrictEqual(yield* fs.readFile(path.join(dir, 'notre.exe')), first)

      const again = yield* runInstaller({ baseUrl: release.baseUrl, dir })
      assert.strictEqual(again.exitCode, 0, again.output)
      assert.include(again.output, 'matches SHA256SUMS: nothing to download')

      const second = encode('MZ second build')
      yield* release.publish(second)
      const updated = yield* runInstaller({ baseUrl: release.baseUrl, dir })
      assert.strictEqual(updated.exitCode, 0, updated.output)
      assert.deepStrictEqual(yield* fs.readFile(path.join(dir, 'notre.exe')), second)
      // The previous binary stepped aside (a running one cannot be overwritten), and the next run clears it.
      assert.deepStrictEqual(yield* fs.readFile(path.join(dir, 'notre.old.exe')), first)
      yield* runInstaller({ baseUrl: release.baseUrl, dir })
      assert.isFalse(yield* fs.exists(path.join(dir, 'notre.old.exe')))
      assert.deepStrictEqual(
        (yield* fs.readDirectory(dir)).filter(name => name.startsWith('.notre.')),
        [],
        'no staged download is left behind',
      )
    }),
  )

  live('refuses a binary that does not match SHA256SUMS and leaves the installed one alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-ps1-' }), 'bin')
      const release = yield* releaseServer
      const good = encode('MZ good build')
      yield* release.publish(good)
      assert.strictEqual((yield* runInstaller({ baseUrl: release.baseUrl, dir })).exitCode, 0)

      yield* release.publish(encode('MZ tampered build'), 'b'.repeat(64))
      const refused = yield* runInstaller({ baseUrl: release.baseUrl, dir })
      assert.strictEqual(refused.exitCode, 1, refused.output)
      assert.include(refused.output, 'does not match SHA256SUMS')
      assert.include(refused.output, 'nothing was installed')
      assert.deepStrictEqual(yield* fs.readFile(path.join(dir, 'notre.exe')), good)
    }),
  )
})
