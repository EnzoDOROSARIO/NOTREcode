import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Option, Path, PlatformError, Schema, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const root = new URL('../../../', import.meta.url)

/** `darwin-arm64`, `linux-x64`: the asset naming of `build.ts --targets`, from this machine's own answers. */
const hostTarget = `${globalThis.process.platform === 'linux' ? 'linux' : globalThis.process.platform}-${globalThis.process.arch === 'x64' ? 'x64' : globalThis.process.arch}`
const releaseTargets = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']
const hostIsReleaseTarget = releaseTargets.includes(hostTarget)

/** Every emitted file, joined: the iroh import lands in whichever chunk the bundler gives it. */
const readBundle = (fs: FileSystem.FileSystem, path: Path.Path, directory: string): Effect.Effect<string, PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const names = yield* fs.readDirectory(directory)
    const parts = yield* Effect.forEach(names, name => {
      const file = path.join(directory, name)
      return Effect.flatMap(fs.stat(file), info => (info.type === 'Directory' ? readBundle(fs, path, file) : fs.readFileString(file)))
    })
    return parts.join('\n')
  })

const run = (command: string, args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env?: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const started = ChildProcess.make(command, [...args], { ...options, extendEnv: true, stdin: 'ignore' })
      const child = yield* spawner.spawn(started)
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  )

/** One row of `plugins list --json`: `status` and `diagnostics` are how an excluded built-in reports itself. */
const BuiltinRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  status: Schema.String,
  diagnostics: Schema.Array(Schema.String),
})

const SumsLine = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}  mao-(darwin-(arm64|x64)|linux-(x64|arm64))$/u, { message: 'a `shasum -a 256` line for one release asset' }),
)

/**
 * Starts the source CLI's `mao serve` on an ephemeral port and answers the address it printed; leaving the scope kills it.
 * The built binary's `--remote` path needs a real server to reach, not a stub.
 */
const serveFromSource = (options: { readonly project: string; readonly home: string; readonly secret: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make('node', [path.join(options.project, 'apps/cli/src/main.ts'), 'serve', '--port', '0'], {
        env: { MAOCODE_HOME: options.home, MAOCODE_PROJECT: options.home, MAOCODE_SECRET_TRIAL: options.secret },
        extendEnv: true,
        stdin: 'ignore',
        killSignal: 'SIGKILL',
      }),
    )
    const printed = yield* Deferred.make<string>()
    yield* Effect.forkScoped(
      child.stdout.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach(line => (line.startsWith('http://') ? Deferred.succeed(printed, line).pipe(Effect.asVoid) : Effect.void)),
      ),
    )
    return { url: yield* Deferred.await(printed) }
  })

describe.skipIf(!hostIsReleaseTarget)('apps/cli/build.ts --targets: the release assets', () => {
  it.live(
    'builds the host target as `mao-<os>-<arch>`, writes SHA256SUMS that verifies, and the binary runs `--version`',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const digest = yield* Digest.Digest
          const project = yield* path.fromFileUrl(root)
          const dist = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-release-assets-' }), 'dist')
          const asset = `mao-${hostTarget}`

          const built = yield* run('node', [path.join(project, 'apps/cli/build.ts'), '--out-dir', dist, '--targets', hostTarget], {
            cwd: project,
          })
          assert.strictEqual(built.exitCode, 0, built.stderr)

          // One asset per requested target, a real executable: the Bun runtime alone is ~60 MiB.
          assert.isTrue(yield* fs.exists(path.join(dist, asset)))
          const size = Number((yield* fs.stat(path.join(dist, asset))).size)
          assert.isAbove(size, 16 * 1024 * 1024)

          // SHA256SUMS: one line per asset, `shasum -a 256 -c` format, and the hash is over the bytes on disk.
          const sums = yield* fs.readFileString(path.join(dist, 'SHA256SUMS'))
          const lines = sums.trimEnd().split('\n')
          assert.lengthOf(lines, 1, sums)
          const line = yield* Schema.decodeUnknownEffect(SumsLine)(lines[0])
          assert.include(line, `  ${asset}`)
          const expected = yield* digest.digestHex(Digest.sha256, yield* fs.readFile(path.join(dist, asset)))
          assert.isTrue(line.startsWith(expected), `${line} starts with ${expected}`)

          // The reader's own tool: the one-liner in the README runs `shasum -a 256 -c` (Linux may only have `sha256sum`).
          for (const checker of [
            ['shasum', ['-a', '256', '-c', 'SHA256SUMS']],
            ['sha256sum', ['-c', 'SHA256SUMS']],
          ] as const) {
            const [command, args] = checker
            const checked = yield* run(command, args, { cwd: dist }).pipe(Effect.option)
            if (Option.isNone(checked)) continue
            assert.strictEqual(checked.value.exitCode, 0, checked.value.stderr)
            assert.include(checked.value.stdout, `${asset}: OK`)
          }

          // A cross-built binary for this machine boots and answers the global flag; no home is written for `--version`.
          const home = path.join(path.dirname(dist), 'home')
          const version = yield* run(path.join(dist, asset), ['--version'], { cwd: path.dirname(dist), env: { MAOCODE_HOME: home } })
          assert.strictEqual(version.exitCode, 0, version.stderr)
          assert.match(version.stdout, /^mao \d+\.\d+\.\d+\n$/u)

          // `--remote` boots the core profile, which must open SQLite through this platform's driver: a Bun binary that
          // used the Node driver died with `Failed to open database` (Bun's `node:sqlite` refuses `allowExtension`), so
          // every remote call failed before the first byte of network I/O.
          const serverHome = path.join(path.dirname(dist), 'server-home')
          yield* fs.makeDirectory(serverHome, { recursive: true })
          yield* fs.writeFileString(
            path.join(serverHome, 'config.json'),
            JSON.stringify({ server: { tokens: [{ token: 'secret:TRIAL', participant: { id: 'release-test', kind: 'human' } }] } }),
          )
          const secret = 'release-token'
          const server = yield* serveFromSource({ project, home: serverHome, secret })
          const remote = yield* run(path.join(dist, asset), ['threads', 'list', '--remote-url', server.url, '--json'], {
            cwd: path.dirname(dist),
            env: { MAOCODE_HOME: serverHome, MAOCODE_SECRET_TRIAL: secret },
          })
          assert.strictEqual(remote.exitCode, 0, remote.stderr)
          const listed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(Schema.Unknown) })))(remote.stdout)
          assert.lengthOf(listed.threads, 0)

          // Every lazily imported workspace package must be inside the bundle: a compiled `mao` embeds its modules in
          // `$bunfs` and cannot resolve one at run time. `@maocode/leftovers` was missing, so its setup died on
          // `import.meta.resolve` and the built-in was excluded: every live config edit of a running `mao serve` then
          // failed with "the new plugin set was not loaded", while the previous plugin set kept serving.
          const binary = path.join(dist, asset)
          const env = (home: string) => ({ MAOCODE_HOME: home, MAOCODE_PROJECT: home })
          const plugins = (home: string) =>
            Effect.gen(function* () {
              const result = yield* run(binary, ['plugins', 'list', '--json'], { cwd: path.dirname(dist), env: env(home) })
              assert.strictEqual(result.exitCode, 0, result.stderr)
              return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(BuiltinRow)))(result.stdout)
            })
          const allHome = path.join(path.dirname(dist), 'all-builtins')
          yield* fs.makeDirectory(allHome, { recursive: true })
          const builtins = (yield* plugins(serverHome)).filter(row => row.kind === 'builtin').map(row => row.id)
          yield* fs.writeFileString(
            path.join(allHome, 'config.json'),
            JSON.stringify({ plugins: { builtin: Object.fromEntries(builtins.map(id => [id, { enabled: true }])) } }),
          )
          // Every entry's own `load` runs when it is enabled: a module the bundle dropped shows up as a resolution failure.
          const unresolvable = (yield* plugins(allHome)).filter(row => row.diagnostics.some(diagnostic => /Cannot find package '@maocode\//u.test(diagnostic)))
          assert.deepStrictEqual(
            unresolvable.map(row => row.id),
            [],
            'the bundle is missing a lazily imported workspace package',
          )
          // The built-in that failed is reachable: its operation answers instead of the command being unknown.
          const leftovers = yield* run(binary, ['leftovers', '--json'], { cwd: path.dirname(dist), env: env(allHome) })
          assert.strictEqual(leftovers.exitCode, 0, leftovers.stderr)
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Schema.Unknown), kinds: Schema.Array(Schema.Unknown) })))(
            leftovers.stdout,
          )

          // A compiled `mao` has no supervisor entry beside its bundle: a read answers the empty state (it used to fail
          // with "this build has no supervisor entry"), and only a start refuses, at once and with the hint.
          const processesHome = path.join(path.dirname(dist), 'processes-home')
          yield* fs.makeDirectory(processesHome, { recursive: true })
          const ps = yield* run(binary, ['ps', '--json'], { cwd: path.dirname(dist), env: env(processesHome) })
          assert.strictEqual(ps.exitCode, 0, ps.stderr)
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.Unknown)))(ps.stdout)
          const psText = yield* run(binary, ['ps'], { cwd: path.dirname(dist), env: env(processesHome) })
          assert.strictEqual(psText.exitCode, 0, psText.stderr)
          assert.include(psText.stdout, 'no processes yet')
          const started = yield* run(binary, ['processes', 'start', 'probe', 'true'], { cwd: path.dirname(dist), env: env(processesHome) })
          assert.notStrictEqual(started.exitCode, 0)
          assert.include(started.stdout + started.stderr, 'this build has no supervisor entry')
          assert.include(started.stdout + started.stderr, 'node apps/cli/src/main.ts processes start')
        }),
      ).pipe(Effect.provide(Digest.layerWebCrypto), Effect.provide(NodeServices.layer)),
    // A rolldown build plus one Bun cross-compile (~130 MiB, plus the runtime download on a cold cache).
    180_000,
  )

  it.live(
    'refuses an unknown target and --no-binaries instead of shipping a partial set',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const project = yield* path.fromFileUrl(root)
        const dist = path.join(yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'maocode-release-refuse-' }), 'dist')
        const build = (...args: ReadonlyArray<string>) => run('node', [path.join(project, 'apps/cli/build.ts'), '--out-dir', dist, ...args], { cwd: project })

        const unknown = yield* build('--targets', 'windows-x64')
        assert.strictEqual(unknown.exitCode, 1, unknown.stderr)
        assert.include(unknown.stdout + unknown.stderr, 'unknown release target: windows-x64')
        assert.include(unknown.stdout + unknown.stderr, releaseTargets.join(', '))

        const conflicting = yield* build('--targets', hostTarget, '--no-binaries')
        assert.strictEqual(conflicting.exitCode, 1, conflicting.stderr)
        assert.include(conflicting.stdout + conflicting.stderr, 'cannot be combined with --no-binaries')
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})

describe('apps/cli/build.ts: the iroh native addon stays out of the bundle', () => {
  it.live(
    'builds the Node bundle instead of following the installed `.node` prebuild',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = yield* path.fromFileUrl(root)
        const dist = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-iroh-external-' }), 'dist')

        // pnpm installs the host's iroh prebuild (`@number0/iroh-linux-x64-gnu` on the release runner), so a bundler
        // that resolves `require('@number0/iroh-…')` hits its `.node` file and stops with UNLOADABLE_DEPENDENCY.
        const built = yield* run('node', [path.join(project, 'apps/cli/build.ts'), '--out-dir', dist, '--no-binaries'], { cwd: project })
        assert.strictEqual(built.exitCode, 0, built.stderr)
        assert.notInclude(built.stderr, 'UNLOADABLE_DEPENDENCY')

        // The specifier survives as a runtime import (carrier-iroh reports IrohUnavailable when it cannot load), and no
        // chunk carries the addon's loader or a platform prebuild path.
        const bundle = yield* readBundle(fs, path, dist)
        assert.include(bundle, '@number0/iroh', 'the dynamic import must stay a runtime specifier')
        assert.notInclude(bundle, '@number0/iroh-')
        assert.notMatch(bundle, /iroh\.[a-z0-9-]+\.node/u)
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})
