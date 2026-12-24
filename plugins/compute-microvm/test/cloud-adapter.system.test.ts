import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { computeAdapterCreate, computeAdapterDestroy, computeAdapterStart, computePlugin, computeProviders } from '@notrecode/compute'
import { fleetEnroll, fleetPlugin, fleetRun } from '@notrecode/fleet'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Option, Path, Redacted } from 'effect'
import { cloudIsolation, MicrovmCloudCli, microvmCloudPlugin, type MicrovmCloudPluginOptions } from '../src/index.ts'
import { makeTestCoordinator } from '@notrecode/fleet/testing'

/**
 * The managed-backend adapter: a libkrun microVM on Microsandbox's cloud, driven through the pinned `msb` CLI. The claims
 * here are the ones a hosted backend has to earn before anyone trusts it with a credential and a bill:
 *
 * 1. it refuses an installation it cannot run (no key resolver, a bare-name `msb`, a floating image, no coordinator URL)
 *    with a hint and without starting a child;
 * 2. its argv are exact and carry neither credential — the API key travels in the CLI child's environment only, the
 *    enrollment token on that child's stdin only;
 * 3. a whole lifecycle runs end to end: create by name, start the worker from the pinned image through `exec --stream`,
 *    a real worker enrolling on a real coordinator and running a command, then stop and remove that exact sandbox and
 *    verify from the backend that it is gone.
 *
 * The `msb` binary here is a scoped fixture (a shell script) that records every argv and plays the sandbox: the
 * `exec` it receives is the real launch wrapper, whose `$@` is the image's `/usr/local/bin/notre`, played by a shim that
 * execs the real `@notrecode/fleet/worker-main`. Nothing here proves the hosted API itself; see the README's proof gate.
 */

/** The pinned CLI version the adapter accepts. */
const pinnedVersion = '0.8.3'
/** An immutable image: a digest, never a tag. */
const pinnedImage = `ghcr.io/notrecode/worker@sha256:${'a'.repeat(64)}`
/** What `secret:MSB_API_KEY` resolves to in these tests. Never allowed on an argv. */
const apiKey = 'msb-test-key-0000'
/** Deliberately another URL than the enrollment answers with: the guest must dial the configured one, never a guess. */
const configuredUrl = 'wss://fleet.example.com/fleet'

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)
const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

/** A scratch workspace, the sqlite file the compute plugin journals into, and the fixture's own directories. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-microvm-cloud-' })
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  yield* fs.writeFileString(path.join(workspace, 'scratch.txt'), 'hello from the workspace\n')

  return { root, workspace, db: path.join(root, 'compute.sqlite'), state: path.join(root, 'msb-state'), log: path.join(root, 'msb-argv.log') }
})
type Scratch = Effect.Success<typeof scratch>

/**
 * The scoped `msb` fixture. It records one line per invocation (`argv: …` plus whether the key reached its environment),
 * answers `--version` with the pinned release, and keeps one file per sandbox under `msb-state` so `inspect`/`stop`/`rm`
 * see the sandbox `create` made. `exec` records its pid and hands the rest of the argv to the launch wrapper unchanged.
 */
const msbFixture = (dir: Scratch) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = path.join(dir.root, 'bin')
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* fs.makeDirectory(dir.state, { recursive: true })
    const workerMain = yield* path.fromFileUrl(new URL(import.meta.resolve('@notrecode/fleet/worker-main')))
    /** The image's `/usr/local/bin/notre`: `notre worker join <url> <flags>` on the real worker entry point. */
    const shim = path.join(bin, 'notre')
    yield* fs.writeFileString(
      shim,
      [
        '#!/bin/sh',
        'if [ "$1" = worker ]; then shift; fi',
        'if [ "$1" = join ]; then shift; fi',
        'url=$1; shift',
        `exec '${process.execPath}' '${workerMain}' --url "$url" "$@"`,
        '',
      ].join('\n'),
    )
    yield* fs.chmod(shim, 0o755)
    const msb = path.join(bin, 'msb')
    yield* fs.writeFileString(
      msb,
      [
        '#!/bin/sh',
        `printf 'argv: %s\\n' "$*" >> '${dir.log}'`,
        `printf 'key=%s\\n' "\${MSB_API_KEY:+set}" >> '${dir.log}'`,
        `STATE='${dir.state}'`,
        'cmd=$1; shift',
        `if [ "$cmd" = --version ]; then echo 'msb ${pinnedVersion}'; exit 0; fi`,
        'case " $* " in *" --remote "*) ;; *) echo "refusing to act locally: msb $cmd $*" >&2; exit 2;; esac',
        'case "$cmd" in',
        '  inspect)',
        '    name=$2',
        '    if [ -f "$STATE/$name" ]; then printf \'{"name":"%s","labels":{"notrecode.compute":"%s"}}\\n\' "$name" "$(cat "$STATE/$name")"; exit 0; fi',
        '    echo "sandbox $name not found" >&2; exit 1;;',
        '  create)',
        "    name=''; label=''",
        '    while [ $# -gt 0 ]; do case "$1" in',
        '      --name) name=$2; shift 2;;',
        '      --label) label=$2; shift 2;;',
        '      --cpus|--memory) shift 2;;',
        '      *) shift;;',
        '    esac; done',
        '    if [ -e "$STATE/$name" ]; then echo "sandbox $name already exists" >&2; exit 1; fi',
        '    printf \'%s\' "${label#notrecode.compute=}" > "$STATE/$name"',
        '    echo "$name"; exit 0;;',
        '  exec)',
        "    name=''",
        '    while [ $# -gt 0 ] && [ "$1" != -- ]; do case "$1" in',
        '      --remote|--stream|--no-tty) shift;;',
        '      *) name=$1; shift;;',
        '    esac; done',
        '    [ "$1" = -- ] && shift',
        '    if [ ! -f "$STATE/$name" ]; then echo "sandbox $name not found" >&2; exit 1; fi',
        '    printf \'%s\\n\' "$$" > "$STATE/$name.pid"',
        // The image's own `/usr/local/bin/notre`, played by the shim: the wrapper runs unchanged, and its `$@` — the
        // argv the adapter passed — reaches the worker with the shim in place of the image's binary.
        '    if [ "$5" = /usr/local/bin/notre ]; then',
        '      script=$3',
        '      shift 5',
        `      exec /bin/sh -c "$script" sh '${shim}' "$@"`,
        '    fi',
        '    exec "$@";;',
        '  stop)',
        "    name=''",
        '    while [ $# -gt 0 ]; do case "$1" in',
        '      --remote) shift;;',
        '      --timeout) shift 2;;',
        '      *) name=$1; shift;;',
        '    esac; done',
        '    if [ ! -f "$STATE/$name" ]; then echo "sandbox $name is not running" >&2; exit 1; fi',
        '    echo "$name"; exit 0;;',
        '  rm)',
        "    name=''",
        '    while [ $# -gt 0 ]; do case "$1" in',
        '      --remote) shift;;',
        '      *) name=$1; shift;;',
        '    esac; done',
        '    if [ ! -f "$STATE/$name" ]; then echo "sandbox $name not found" >&2; exit 1; fi',
        '    if [ -f "$STATE/$name.pid" ]; then kill "$(cat "$STATE/$name.pid")" 2>/dev/null; /bin/rm -f "$STATE/$name.pid"; fi',
        '    /bin/rm -f "$STATE/$name"',
        '    echo "removed $name"; exit 0;;',
        '  *)',
        '    echo "unsupported command $cmd" >&2; exit 2;;',
        'esac',
        '',
      ].join('\n'),
    )
    yield* fs.chmod(msb, 0o755)

    const read = fs.readFileString(dir.log).pipe(Effect.orElseSucceed(() => ''))
    const sandboxes = fs.readDirectory(dir.state).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    return { msb, shim, bin, readLog: read, sandboxes }
  })
type Fixture = Effect.Success<ReturnType<typeof msbFixture>>

/** A configured adapter over the fixture, or a deliberately unconfigured one. */
const settings = (fixture: Fixture, extra: Partial<MicrovmCloudPluginOptions> = {}): MicrovmCloudPluginOptions => ({
  msb: fixture.msb,
  image: pinnedImage,
  coordinatorUrl: configuredUrl,
  homeRoot: `${fixture.bin}/msb-home`,
  resolveSecret: () => Effect.succeed(Redacted.make(apiKey)),
  ...extra,
})

/**
 * One process lifetime of the coordinator, the compute plugin and the managed-backend adapter. The adapter's settings are
 * built from the coordinator's own URL, because the guest dials the configured one — never one this plugin guesses.
 */
const boot = Effect.fn('cloud adapter boot')(function* (input: {
  readonly dir: Scratch
  readonly cloud: (coordinatorUrl: string) => MicrovmCloudPluginOptions
}) {
  const path = yield* Path.Path
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 30_000, heartbeatMs: 250 })
  const storage = yield* Layer.build(SqlitePlatform.node({ filename: input.dir.db }))
  const kernel = yield* makeKernel([
    fleetPlugin({ coordinator }),
    computePlugin({ enrollTimeoutMs: 30_000 }),
    microvmCloudPlugin(input.cloud(coordinator.url)),
  ]).pipe(Effect.provideContext(storage))
  yield* Effect.annotateCurrentSpan({ db: path.basename(input.dir.db) })

  return { kernel, coordinator }
})

describe('compute-microvm managed backend (microvm-cloud)', () => {
  it.live('an installation it cannot run is refused with a hint and starts no child', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const fixture = yield* msbFixture(dir)
        const refused = yield* boot({ dir, cloud: () => ({ ...settings(fixture), resolveSecret: undefined }) })
        const providers = yield* refused.kernel.invoke(computeProviders, {})
        const provider = providers.find(each => each.provider === 'microvm-cloud')
        assert.isDefined(provider)
        assert.isFalse(provider?.configured)
        assert.include(provider?.hint ?? '', 'secret:MSB_API_KEY')
        const failure = yield* Effect.flip(
          refused.kernel.invoke(computeAdapterCreate, { provider: 'microvm-cloud', machineId: 'vm-refused', spec: { cpu: 1 } }),
        )
        assert.include(failure.message, 'not configured')
        // A refusal names the setting to fix; it never invokes the CLI, so a wrong configuration cannot spend anything.
        assert.strictEqual(yield* fixture.readLog, '')
      }),
    ),
  )

  it.live('a bare-name binary, a floating image or no coordinator URL is refused by name', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const fixture = yield* msbFixture(dir)
        const cases: ReadonlyArray<{ readonly cloud: () => MicrovmCloudPluginOptions; readonly names: string }> = [
          { cloud: () => settings(fixture, { msb: 'msb' }), names: 'compute-microvm.cloud.msb' },
          { cloud: () => settings(fixture, { image: 'ghcr.io/notrecode/worker:latest' }), names: 'compute-microvm.cloud.image' },
          // The setting is required: an installation that omits it has no URL the guest could dial.
          {
            cloud: () => {
              const { coordinatorUrl: _omitted, ...rest } = settings(fixture)
              return rest
            },
            names: 'compute-microvm.cloud.coordinatorUrl',
          },
        ]
        for (const refusedCase of cases) {
          const refused = yield* boot({ dir, cloud: refusedCase.cloud })
          const provider = (yield* refused.kernel.invoke(computeProviders, {})).find(each => each.provider === 'microvm-cloud')
          assert.isFalse(provider?.configured)
          assert.include(provider?.hint ?? '', refusedCase.names)
        }
        assert.strictEqual(yield* fixture.readLog, '')
      }),
    ),
  )

  it('builds the exact lifecycle argv: key only in the child environment, token only on its stdin', () => {
    const name = MicrovmCloudCli.sandboxName('vm-cloud-1')
    assert.strictEqual(name, 'notrecode-vm-cloud-1')
    assert.deepStrictEqual(cloudIsolation, { kind: 'microvm', via: 'microsandbox-cloud (libkrun)', warning: null })
    assert.deepStrictEqual(MicrovmCloudCli.create({ name, machineId: 'vm-cloud-1', image: pinnedImage, cpu: 2, memoryMb: 2048 }), [
      'create',
      '--remote',
      '--name',
      name,
      '--label',
      'notrecode.compute=vm-cloud-1',
      '--cpus',
      '2',
      '--memory',
      '2048M',
      pinnedImage,
    ])
    // The image's own `notre`, the configured coordinator URL, and the worker flags — one shell reads the token on stdin.
    const exec = MicrovmCloudCli.exec({
      name,
      command: ['/usr/local/bin/notre', 'worker', 'join', configuredUrl, '--id', 'vm-cloud-1', '--slots', '1'],
    })
    assert.deepStrictEqual(exec, [
      'exec',
      '--remote',
      '--stream',
      '--no-tty',
      name,
      '--',
      '/bin/sh',
      '-c',
      MicrovmCloudCli.launchWrapper,
      'sh',
      '/usr/local/bin/notre',
      'worker',
      'join',
      configuredUrl,
      '--id',
      'vm-cloud-1',
      '--slots',
      '1',
    ])
    // One token, read once, never an argument and never a file.
    assert.strictEqual(MicrovmCloudCli.launchWrapper.match(/read -r token/g)?.length, 1)
    assert.notInclude(exec.join(' '), 'MSB_API_KEY')
    assert.deepStrictEqual(MicrovmCloudCli.inspect(name), ['inspect', '--remote', name, '--format', 'json'])
    assert.deepStrictEqual(MicrovmCloudCli.stop({ name, timeoutSeconds: 30 }), ['stop', '--remote', '--timeout', '30', name])
    // An exact name, never a label-wide delete.
    assert.deepStrictEqual(MicrovmCloudCli.remove(name), ['rm', '--remote', name])
  })

  it.live(
    'provisions, enrolls a real worker from the pinned image, runs work and removes that sandbox',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const fixture = yield* msbFixture(dir)
          const booted = yield* boot({ dir, cloud: coordinatorUrl => settings(fixture, { coordinatorUrl, workerHome: `${dir.root}/worker` }) })
          const created = yield* booted.kernel.invoke(computeAdapterCreate, {
            provider: 'microvm-cloud',
            machineId: 'vm-cloud-1',
            spec: { cpu: 2, memoryMb: 2048 },
          })
          assert.deepStrictEqual(created.isolation, cloudIsolation)
          assert.include(created.handle, 'notrecode-vm-cloud-1')
          const enrollment = yield* booted.kernel.invoke(fleetEnroll, { ttlMs: 60_000, workerId: 'vm-cloud-1' })
          yield* booted.kernel.invoke(computeAdapterStart, {
            provider: 'microvm-cloud',
            machineId: 'vm-cloud-1',
            handle: created.handle,
            spec: { cpu: 2, memoryMb: 2048 },
            // A decoy: the guest dials the configured URL, never this one.
            coordinatorUrl: 'wss://enrollment.invalid/fleet',
            token: Redacted.make(enrollment.token, { label: 'enrollment token' }),
          })
          const joined = yield* booted.coordinator.awaitWorker('vm-cloud-1').pipe(Effect.timeoutOption('8 seconds'))
          assert.isTrue(Option.isSome(joined), `the exec the adapter launched did not enroll a worker:\n${yield* fixture.readLog}`)

          const run = yield* booted.kernel.invoke(fleetRun, { command: 'cat scratch.txt', workspace: dir.workspace, placement: 'remote' })
          assert.strictEqual(run.placement.chosen, 'remote')
          assert.strictEqual(run.result.stdout, 'hello from the workspace\n')
          assert.strictEqual(run.result.ranOn, 'vm-cloud-1')

          yield* booted.kernel.invoke(computeAdapterDestroy, { provider: 'microvm-cloud', machineId: 'vm-cloud-1', handle: created.handle })
          const left = yield* fixture.sandboxes
          assert.deepStrictEqual(
            left.filter(entry => entry.startsWith('notrecode-vm-cloud-1')),
            [],
            `the sandbox is still on the backend: ${left.join(', ')}`,
          )

          const log = yield* fixture.readLog
          const lines = log.split('\n').filter(line => line.startsWith('argv: '))
          // The observation channel: the enrollment token and the API key are in no argv at all.
          assert.notInclude(log, enrollment.token)
          assert.notInclude(log, apiKey)
          assert.include(
            lines.join('\n'),
            `argv: create --remote --name notrecode-vm-cloud-1 --label notrecode.compute=vm-cloud-1 --cpus 2 --memory 2048M ${pinnedImage}`,
          )
          // The wrapper's own newlines split the record, so the launch is read from the log text, not one line.
          assert.include(log, 'argv: exec --remote --stream --no-tty notrecode-vm-cloud-1 -- /bin/sh -c IFS= read -r token')
          // The guest dials the configured URL, and the image's own `notre` runs the wrapper's argv verbatim.
          assert.include(log, ` ${booted.coordinator.url} --id vm-cloud-1 `)
          assert.notInclude(log, 'enrollment.invalid')
          assert.include(log, ' /usr/local/bin/notre worker join ')
          assert.notInclude(log, 'MSB_API_KEY')
          // Exactly this name, and no label-wide teardown.
          assert.isTrue(lines.some(line => line === 'argv: stop --remote --timeout 30 notrecode-vm-cloud-1'))
          assert.isTrue(lines.some(line => line === 'argv: rm --remote notrecode-vm-cloud-1'))
          assert.isFalse(lines.some(line => line.startsWith('argv: stop --label') || line.startsWith('argv: rm --label')))
          // The key reached the CLI child's environment, which is the only place it may travel.
          assert.isTrue(log.split('\n').includes('key=set'))
          assert.isFalse(yield* fs.exists(dir.log).pipe(Effect.map(exists => !exists)))
        }),
      ),
    // A real worker process boots on a loaded machine, enrolls, runs one command and is removed: well over the 10 s
    // default, and every wait inside is a signal (the coordinator's enrollment, the client's exit), never a sleep.
    30_000,
  )
})
