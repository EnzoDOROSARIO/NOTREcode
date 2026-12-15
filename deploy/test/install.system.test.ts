import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Ref, Scope, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess } from 'effect/process'

/**
 * `deploy/install/install.sh`, driven the way a person runs it: a real `sh` process against a local server with a
 * release's shape (`cli/latest.txt`, `cli/<version>/SHA256SUMS`, `cli/<version>/notre-<target>`). The binary is a shell
 * stub, so what is proven here is the installer — platform detection, the checksum refusal, the in-place update and the
 * `setup --web` hand-off — not the CLI's own behavior.
 */

/** The checkout the test runs in: `deploy/install/install.sh` beside the test's own package. */
const repoRoot = `${import.meta.dirname}/../..`

const script = `${repoRoot}/deploy/install/install.sh`

/** The one asset this machine would run, so the test exercises the installer's real `uname` branches. */
const assetOf = (platform: string, arch: string) => {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin') return 'darwin-x64'
  if (arch === 'arm64') return 'linux-arm64'
  return 'linux-x64'
}

const fakeSum = (_name: string) => 'a'.repeat(64)

const sha256 = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, bytes)
  }).pipe(Effect.provide(Digest.layerWebCrypto))

/** A shell script standing in for the release binary: it records the exact command line it was run with. */
const stubBinary = '#!/bin/sh\nprintf \'%s\\n\' "$*" > "$MARKER"\n'

const encode = (text: string) => new TextEncoder().encode(text)

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** A release's `SHA256SUMS`: the real hash of this machine's asset, placeholder hashes for the others. */
const sumsOf = (options: { readonly target: string; readonly hash: string }) =>
  ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'].map(name => `${name === options.target ? options.hash : fakeSum(name)}  notre-${name}`).join('\n')

interface Release {
  readonly baseUrl: string
  readonly asset: Ref.Ref<Uint8Array>
  readonly sums: Ref.Ref<string>
  /** `cli/latest.txt`: an absolute URL, so it carries this server's own address. */
  readonly latest: Ref.Ref<string>
  /** Every path the installer asked for, in order. */
  readonly requests: Ref.Ref<ReadonlyArray<string>>
}

/** A local server shaped like the release bucket: `cli/latest.txt`, one version directory, one asset. */
const releaseServer = () =>
  Effect.gen(function* () {
    const asset = yield* Ref.make<Uint8Array>(new Uint8Array())
    const sums = yield* Ref.make('')
    const latest = yield* Ref.make('')
    const requests = yield* Ref.make<ReadonlyArray<string>>([])
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          yield* Ref.update(requests, seen => [...seen, request.url])
          if (request.url.endsWith('/cli/latest.txt')) return HttpServerResponse.text(yield* Ref.get(latest))
          if (request.url.endsWith('/SHA256SUMS')) return HttpServerResponse.text(yield* Ref.get(sums))
          if (/\/notre-(?:darwin|linux)-/u.test(request.url)) return HttpServerResponse.uint8Array(yield* Ref.get(asset))

          return HttpServerResponse.text('not found', { status: 404 })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl, asset, sums, latest, requests } satisfies Release
  })

interface Installed {
  readonly exitCode: number
  readonly output: string
}

/** `sh deploy/install/install.sh`, with no terminal: the shape of `curl … | sh` in a script. */
const runInstaller = (options: {
  readonly baseUrl: string
  readonly installDir: string
  readonly marker: string
  readonly args?: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
  readonly path?: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      // `PATH` is either the case's shim (an unsupported `uname`) or this process's, so `curl` and `shasum` resolve.
      const env = {
        NOTRE_RELEASE_BASE_URL: options.baseUrl,
        NOTRE_INSTALL_DIR: options.installDir,
        MARKER: options.marker,
        PATH: options.path ?? process.env['PATH'],
        ...options.env,
      }
      const child = yield* ChildProcess.make('sh', [script, ...(options.args ?? [])], {
        env,
        extendEnv: true,
        stdin: 'ignore',
      })
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))],
        { concurrency: 'unbounded' },
      )

      return { exitCode: Number(exitCode), output: `${stdout}${stderr}` } satisfies Installed
    }),
  )

describe('the install one-liner', () => {
  // NodeServices is what the test provides; each case also opens a scope for its own directory and server.
  type TestServices = Layer.Success<typeof NodeServices.layer> | Scope.Scope

  // One real `sh`, one loopback server and a few curl round trips per case: seconds, not milliseconds.
  const live = (name: string, test: () => Effect.Effect<void, unknown, TestServices>) =>
    it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 20_000)

  /**
   * Installs into a directory that is not on `PATH`, with `SHELL` as the one thing that differs: the only state in which
   * the installer advises where to put the line.
   */
  const installOffPath = (shell: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-' })
      const installDir = path.join(dir, 'bin')
      const target = assetOf(process.platform, process.arch)
      const stub = encode(stubBinary)
      const hash = yield* sha256(stub)
      const release = yield* releaseServer()
      yield* Ref.set(release.asset, stub)
      yield* Ref.set(release.sums, sumsOf({ target, hash }))
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.1/\n`)
      const installed = yield* runInstaller({
        baseUrl: release.baseUrl,
        installDir,
        marker: path.join(dir, 'ran'),
        env: { SHELL: shell },
      })

      return { installDir, ...installed }
    })

  live('installs the verified binary and prints the next command when nothing can show a browser', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-' })
      const marker = path.join(dir, 'ran')
      const installDir = path.join(dir, 'bin')
      const target = assetOf(process.platform, process.arch)
      const stub = encode(stubBinary)
      const hash = yield* sha256(stub)
      const release = yield* releaseServer()
      yield* Ref.set(release.asset, stub)
      yield* Ref.set(release.sums, sumsOf({ target, hash }))
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.1/\n`)

      const installed = yield* runInstaller({ baseUrl: release.baseUrl, installDir, marker })
      assert.strictEqual(installed.exitCode, 0, installed.output)
      assert.include(installed.output, `installed notre 0.0.1 at ${installDir}/notre`, 'the version and the path it wrote')
      assert.include(installed.output, 'SHA256 ok', 'the check it passed is named')
      assert.include(installed.output, 'next: notre setup --web', 'with no terminal the setup page is a printed command')
      assert.isFalse(yield* fs.exists(marker), 'no terminal: nothing ran `setup --web`')

      assert.deepStrictEqual(decode(yield* fs.readFile(path.join(installDir, 'notre'))), stubBinary, 'the installed bytes are the asset SHA256SUMS covered')
      const info = yield* fs.stat(path.join(installDir, 'notre'))
      assert.strictEqual(Number(info.mode) & 0o111, 0o111, 'it can be executed')

      assert.deepStrictEqual(yield* Ref.get(release.requests), ['/cli/latest.txt', '/cli/0.0.1/SHA256SUMS', `/cli/0.0.1/notre-${target}`])
    }),
  )

  live('refuses a download that does not match SHA256SUMS, and installs nothing', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-' })
      const marker = path.join(dir, 'ran')
      const installDir = path.join(dir, 'bin')
      const target = assetOf(process.platform, process.arch)
      // The sums cover the stub; the server hands out different bytes, the way a replaced or corrupted asset looks.
      const hash = yield* sha256(encode(stubBinary))
      const release = yield* releaseServer()
      yield* Ref.set(release.asset, encode(`${stubBinary}echo tampered\n`))
      yield* Ref.set(release.sums, sumsOf({ target, hash }))
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.1/\n`)

      const refused = yield* runInstaller({ baseUrl: release.baseUrl, installDir, marker })
      assert.notStrictEqual(refused.exitCode, 0, refused.output)
      assert.include(refused.output, 'does not match SHA256SUMS')
      assert.include(refused.output, 'nothing was installed')
      assert.isFalse(yield* fs.exists(path.join(installDir, 'notre')), 'a binary that fails its checksum is never installed')
      assert.deepStrictEqual(yield* fs.readDirectory(installDir), [], 'no staged file is left behind')
      assert.isFalse(yield* fs.exists(marker), 'and it is never run')
    }),
  )

  live('names the covered platforms instead of guessing a binary', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-' })
      const marker = path.join(dir, 'ran')
      const installDir = path.join(dir, 'bin')
      // A `uname` this repo's release has no asset for: the installer asks the machine, so the machine answers.
      const shim = path.join(dir, 'shim')
      yield* fs.makeDirectory(shim, { recursive: true })
      yield* fs.writeFileString(path.join(shim, 'uname'), '#!/bin/sh\ncase "$1" in -m) echo mips ;; *) echo Plan9 ;; esac\n')
      yield* fs.chmod(path.join(shim, 'uname'), 0o755)
      const release = yield* releaseServer()
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.1/\n`)

      const unsupported = yield* runInstaller({
        baseUrl: release.baseUrl,
        installDir,
        marker,
        path: `${shim}:${process.env['PATH'] ?? ''}`,
      })
      assert.notStrictEqual(unsupported.exitCode, 0, unsupported.output)
      assert.include(unsupported.output, 'no release binary for Plan9-mips')
      assert.include(unsupported.output, 'macOS arm64')
      assert.include(unsupported.output, 'Linux arm64')
      assert.deepStrictEqual(yield* Ref.get(release.requests), [], 'nothing is downloaded for a platform with no asset')
      assert.isFalse(yield* fs.exists(path.join(installDir, 'notre')))
    }),
  )

  live('re-running updates the existing binary in place, and a matching one is left alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-' })
      const marker = path.join(dir, 'ran')
      const installDir = path.join(dir, 'bin')
      const target = assetOf(process.platform, process.arch)
      const first = encode(stubBinary)
      const firstHash = yield* sha256(first)
      const release = yield* releaseServer()
      yield* Ref.set(release.asset, first)
      yield* Ref.set(release.sums, sumsOf({ target, hash: firstHash }))
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.1/\n`)

      const installed = yield* runInstaller({ baseUrl: release.baseUrl, installDir, marker })
      assert.strictEqual(installed.exitCode, 0, installed.output)

      // A newer release: the same URL, new bytes and a new hash. Re-running the same line is the update path.
      const second = encode('#!/bin/sh\necho second\n')
      const secondHash = yield* sha256(second)
      yield* Ref.set(release.asset, second)
      yield* Ref.set(release.sums, sumsOf({ target, hash: secondHash }))
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.2/\n`)
      const updated = yield* runInstaller({ baseUrl: release.baseUrl, installDir, marker })
      assert.strictEqual(updated.exitCode, 0, updated.output)
      assert.include(updated.output, 'installed notre 0.0.2')
      assert.strictEqual(decode(yield* fs.readFile(path.join(installDir, 'notre'))), '#!/bin/sh\necho second\n', 'the new bytes replaced the old')
      assert.deepStrictEqual(yield* fs.readDirectory(installDir), ['notre'], 'one binary, no staged or backed-up copy')

      // The same release again: the check runs, nothing is downloaded, and it still exits 0.
      const before = (yield* Ref.get(release.requests)).length
      const again = yield* runInstaller({ baseUrl: release.baseUrl, installDir, marker })
      assert.strictEqual(again.exitCode, 0, again.output)
      assert.include(again.output, 'already installed')
      assert.strictEqual((yield* Ref.get(release.requests)).length, before + 2, 'only latest.txt and SHA256SUMS, no asset')
    }),
  )

  live('hands the terminal to `notre setup --web` when a person is watching', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-install-' })
      const marker = path.join(dir, 'ran')
      const installDir = path.join(dir, 'bin')
      const target = assetOf(process.platform, process.arch)
      const stub = encode(stubBinary)
      const hash = yield* sha256(stub)
      const release = yield* releaseServer()
      yield* Ref.set(release.asset, stub)
      yield* Ref.set(release.sums, sumsOf({ target, hash }))
      yield* Ref.set(release.latest, `${release.baseUrl}/cli/0.0.1/\n`)

      // NOTRE_SETUP=1 is what a wrapper uses when it forwards a terminal of its own: the same path a TTY takes.
      const setup = yield* runInstaller({ baseUrl: release.baseUrl, installDir, marker, env: { NOTRE_SETUP: '1' } })
      assert.strictEqual(setup.exitCode, 0, setup.output)
      assert.strictEqual(yield* fs.readFileString(marker), 'setup --web\n', 'the installed binary ran, with the setup page')
    }),
  )

  live('tells a zsh user to append the PATH line to ~/.zshrc', () =>
    Effect.gen(function* () {
      const { exitCode, installDir, output } = yield* installOffPath('/bin/zsh')
      assert.strictEqual(exitCode, 0, output)
      assert.include(output, `${installDir} is not on your PATH`)
      assert.include(output, `export PATH="${installDir}:$PATH"' >> ~/.zshrc`, 'the file zsh reads at startup')
      assert.notInclude(output, '~/.profile', 'zsh does not read ~/.profile')
    }),
  )

  live('tells a bash user to append the PATH line to the file bash reads on this platform', () =>
    Effect.gen(function* () {
      const { exitCode, installDir, output } = yield* installOffPath('/bin/bash')
      const profile = process.platform === 'darwin' ? '~/.bash_profile' : '~/.bashrc'
      assert.strictEqual(exitCode, 0, output)
      assert.include(output, `export PATH="${installDir}:$PATH"' >> ${profile}`)
      assert.notInclude(output, '~/.zshrc', 'bash does not read ~/.zshrc')
    }),
  )

  live('tells a fish user to run fish_add_path, not to export PATH', () =>
    Effect.gen(function* () {
      const { exitCode, installDir, output } = yield* installOffPath('/opt/homebrew/bin/fish')
      assert.strictEqual(exitCode, 0, output)
      assert.include(output, `fish_add_path "${installDir}"`, 'fish keeps its own PATH in a universal variable')
      assert.notInclude(output, 'export PATH', 'an export line is not what fish needs')
    }),
  )

  live('falls back to ~/.profile for any other shell, or none named at all', () =>
    Effect.gen(function* () {
      for (const shell of ['/bin/dash', '']) {
        const { exitCode, installDir, output } = yield* installOffPath(shell)
        assert.strictEqual(exitCode, 0, output)
        assert.include(output, `export PATH="${installDir}:$PATH"' >> ~/.profile`, `SHELL=${shell || 'unset'}`)
        assert.notInclude(output, '~/.zshrc')
      }
    }),
  )
})
