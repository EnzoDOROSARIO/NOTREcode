import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { exists, noGrant, platform, serve } from './harness.ts'

const python = '/usr/bin/python3'
/** Absolute paths only, like the host resolves it: a PATH lookup could pick a look-alike. */
const unshareCandidates = ['/usr/bin/unshare', '/bin/unshare', '/run/current-system/sw/bin/unshare']

/**
 * What a Linux box needs for this proof to mean anything: `unshare --user --map-root-user --net` creates the user and
 * network namespaces, which needs unprivileged user namespaces. A box that forbids them is reported here, never skipped.
 */
const sysctls = [
  'sysctl kernel.unprivileged_userns_clone=1 (where that sysctl exists)',
  'sysctl user.max_user_namespaces > 0',
  'sysctl kernel.apparmor_restrict_unprivileged_userns=0 on Ubuntu 23.10+ (AppArmor restricts unprivileged user namespaces by default)',
].join(', and ')

/** Fails with the package to install rather than skipping: a system test that skips proves nothing. */
const needPython = Effect.gen(function* () {
  if (yield* exists(python)) return
  return yield* Effect.die(
    new Error(`${python} is missing, so the stdio isolation cannot be proven: install python3 (apt install python3, or nix profile install nixpkgs#python3)`),
  )
})

/**
 * `unshare` exists on every Linux box and still dies where user namespaces are restricted, so the test that claims what
 * the namespace refuses runs the prefix first and names the sysctl to change when it cannot.
 */
const needNamespaces = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const present: Array<string> = []
  for (const candidate of unshareCandidates) if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) present.push(candidate)
  const binary = present[0]
  if (binary === undefined) return yield* Effect.die(new Error('unshare is missing, so the namespace isolation cannot be proven: install util-linux'))
  const ran = Effect.scoped(
    Effect.flatMap(spawner.spawn(ChildProcess.make(binary, ['--user', '--map-root-user', '--net', 'true'], { stdin: 'ignore' })), child => child.exitCode),
  ).pipe(Effect.orElseSucceed(() => 1))
  const outcome = yield* Effect.timeoutOption(ran, '5 seconds')
  if (!(Option.isSome(outcome) && Number(outcome.value) === 0))
    return yield* Effect.die(
      new Error(`unshare --user --map-root-user --net does not run on this Linux box, so its network denial cannot be proven: check ${sysctls}`),
    )
})

const probeRoot = Effect.flatMap(Path.Path, path => Effect.orDie(path.fromFileUrl(new URL('./fixtures', import.meta.url))))

/** A loopback server the plugin's `probe.connect` tries to reach; the same port is offered to a granted plugin below. */
const loopbackServer = Effect.gen(function* () {
  const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
  yield* Effect.forkScoped(server.run(() => Effect.void))
  if (server.address._tag !== 'InetAddressV4') return yield* Effect.die(new Error('the loopback server has no TCP port'))
  return server.address.port
})

describe.skipIf(globalThis.process.platform !== 'linux')('stdio plugins in a Linux network namespace', () => {
  it.effect(
    'a plugin not granted net reaches no listener, and the path its grant names is still writable',
    () =>
      Effect.gen(function* () {
        yield* needPython
        yield* needNamespaces
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-linux-stdio-' }))
        const writable = path.join(scratch, 'granted')
        yield* fs.makeDirectory(writable, { recursive: true })
        const port = yield* loopbackServer
        // No `allowUnenforced`: on Linux the host enforces `net` with `unshare`, so a plugin not granted it runs inside the
        // namespace and a host that could not take the network away would refuse this plugin instead of serving it.
        const { kernel } = yield* serve({
          id: 'probe',
          version: '1.0.0',
          kind: 'stdio',
          root: yield* probeRoot,
          entry: ['python3', 'probe.py'],
          grant: { ...noGrant, write: [writable] },
        })
        // The namespace takes the network only: the filesystem stays as it was, so the granted path is still writable.
        assert.strictEqual(yield* kernel.invokeEncoded('probe.write', { path: path.join(writable, 'ok.txt') }), 'written')
        // A fresh network namespace holds a downed loopback: the connect never leaves it (ENETUNREACH, errno 101).
        assert.match(String(yield* kernel.invokeEncoded('probe.connect', { port })), /^denied: 101$/u)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // One Python start (~0.5 s) plus the wrapper probe.
    20_000,
  )

  it.effect(
    'a plugin granted net connects to the same port, so the refusal above is the namespace and not a dead server',
    () =>
      Effect.gen(function* () {
        yield* needPython
        const port = yield* loopbackServer
        // The fixture's hello says `probe`, and the host refuses a hello that disagrees with the manifest, so both tests
        // here serve the same id in their own kernel.
        const { kernel } = yield* serve({
          id: 'probe',
          version: '1.0.0',
          kind: 'stdio',
          root: yield* probeRoot,
          entry: ['python3', 'probe.py'],
          grant: { ...noGrant, net: true },
        })
        assert.strictEqual(yield* kernel.invokeEncoded('probe.connect', { port }), 'connected')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // One Python start (~0.5 s).
    20_000,
  )
})
