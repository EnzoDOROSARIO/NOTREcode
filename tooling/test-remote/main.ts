import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@maocode/kernel'
import { Config, Console, Effect, FileSystem, Layer, Path, Stdio, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { build } from 'rolldown'
import { fleetAwaitWorker, fleetDrain, fleetEnroll, fleetPlugin, makeCoordinator } from '../../plugins/fleet/src/index.ts'
import { RemoteTestFailure, runOnWorker } from './runner.ts'
import { parseWorkerId } from './worker.ts'

const usage = 'Usage: pnpm run test:remote -- <system|acceptance> [file filters]'
const sshHint = 'Check BatchMode SSH and reverse forwarding, then check the worker setup in verification/README.md.'

const gitIgnoredInventory = Effect.fn('remote tests inventory')(function* (root: string) {
  const listing = yield* ChildProcess.make('jj', ['file', 'list', '-T', 'if(file_type == "file", path ++ "\\0")'], { cwd: root, stderr: 'inherit' })
  const text = yield* Stream.mkString(Stream.decodeText(listing.stdout))
  const code = yield* listing.exitCode
  const files = text.split('\0').filter(Boolean)
  if (code !== 0 || !files.includes('pnpm-lock.yaml') || !files.includes('tooling/test-remote/worker.sh'))
    return yield* new RemoteTestFailure({ message: 'cannot inventory the maocode workspace', hint: 'Run this from the root of a maocode jj workspace.' })
  return files
})

// ssh transports only the worker bootstrap and the loopback tunnel. The workspace and tests travel through fleet.
const bootstrap = (input: { readonly port: string; readonly workerId: string }) =>
  [
    'set -eu',
    'umask 077',
    'export PATH="$HOME/.nix-profile/bin:$HOME/.local/bin:$PATH"',
    'command -v node pnpm bash tar flock sha256sum >/dev/null || { echo "Missing worker tools; see verification/README.md" >&2; exit 1; }',
    'IFS= read -r MAOCODE_ENROLLMENT_TOKEN',
    'export MAOCODE_ENROLLMENT_TOKEN',
    'home=$(mktemp -d /tmp/maocode-test-remote.XXXXXXXX)',
    `case "$home" in /tmp/maocode-test-remote.????????) trap 'rm -rf -- "$home"' EXIT;; *) exit 1;; esac`,
    'cat > "$home/worker.mjs"',
    `node "$home/worker.mjs" --url ws://127.0.0.1:${input.port} --id ${input.workerId} --labels heavy-tests --tools node,pnpm --slots 2 --home "$home"`,
  ].join('\n')

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const argv = yield* stdio.args
  const [project, ...files] = argv[0] === '--' ? argv.slice(1) : argv
  if (project === '--help' || project === '-h') return yield* Console.log(usage).pipe(Effect.as(0))
  if ((project !== 'system' && project !== 'acceptance') || files.some(file => file.startsWith('-')))
    return yield* new RemoteTestFailure({ message: 'choose system or acceptance and pass only file filters', hint: usage })
  const target = yield* Config.String('MAOCODE_TEST_REMOTE_SSH').pipe(Config.withDefault('astahmer@cachyos-x8664-alex'))
  if (!/^(?:[\w.-]+@)?[a-z0-9][\w.-]*$/iu.test(target))
    return yield* new RemoteTestFailure({ message: 'invalid MAOCODE_TEST_REMOTE_SSH', hint: 'Use an SSH alias or user@host.' })
  const workerId = parseWorkerId(yield* Config.String('MAOCODE_TEST_REMOTE_WORKER').pipe(Config.withDefault('')))
  if (workerId === undefined)
    return yield* new RemoteTestFailure({
      message: 'invalid MAOCODE_TEST_REMOTE_WORKER',
      hint: 'Use a short worker name, such as cachyos or m1-perso.',
    })

  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const root = path.resolve('.')
  const inventory = yield* gitIgnoredInventory(root)
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-test-remote-' })
  const bundle = path.join(temp, 'worker.mjs')
  yield* Effect.tryPromise({
    try: () => build({ input: path.join(root, 'plugins/fleet/src/worker-main.ts'), platform: 'node', output: { file: bundle, format: 'esm' }, write: true }),
    catch: cause =>
      new RemoteTestFailure({ message: `cannot bundle the fleet worker: ${String(cause)}`, hint: 'Run pnpm install --frozen-lockfile and retry.' }),
  })
  const source = yield* fs.readFile(bundle)
  const coordinator = yield* makeCoordinator({ host: '127.0.0.1', leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const kernel = yield* makeKernel([fleetPlugin({ coordinator, snapshotFiles: inventory })])
  const enrollment = yield* kernel.invoke(fleetEnroll, { workerId })
  const port = new URL(enrollment.url).port
  const ssh = yield* ChildProcess.make(
    'ssh',
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ControlPath=none',
      '-o',
      'ForwardAgent=no',
      '-R',
      `127.0.0.1:${port}:127.0.0.1:${port}`,
      '--',
      target,
      bootstrap({ port, workerId }),
    ],
    { stdin: Stream.make(new TextEncoder().encode(`${enrollment.token}\n`), source), stdout: 'inherit', stderr: 'inherit', forceKillAfter: '2 seconds' },
  )
  const joined = yield* Effect.raceFirst(
    kernel.invoke(fleetAwaitWorker, { workerId, timeoutMs: 25_000 }),
    ssh.exitCode.pipe(Effect.flatMap(code => new RemoteTestFailure({ message: `SSH ended before the worker joined (exit ${code})`, hint: sshHint }))),
  )
  if (!joined.labels.includes('heavy-tests')) return yield* new RemoteTestFailure({ message: 'the worker did not advertise heavy-tests', hint: sshHint })
  yield* Console.error(`[remote] ${project} on ${workerId}; syncing ${inventory.length} workspace paths`)
  const started = performance.now()
  const outcome = yield* runOnWorker({
    kernel,
    command: {
      workerId,
      workspace: root,
      binary: 'bash',
      args: ['tooling/test-remote/worker.sh', project, ...files],
      env: { MAOCODE_ENROLLMENT_TOKEN: null },
      timeoutMs: 30 * 60_000,
    },
    stdout: text => Stream.run(Stream.make(text), stdio.stdout({ endOnDone: false })),
    stderr: text => Stream.run(Stream.make(text), stdio.stderr({ endOnDone: false })),
  }).pipe(Effect.result)
  yield* kernel.invoke(fleetDrain, { workerId, timeoutMs: 0 })
  const stopped = yield* ssh.exitCode.pipe(
    Effect.timeoutOrElse({ duration: '10 seconds', orElse: () => new RemoteTestFailure({ message: 'worker did not stop after drain', hint: sshHint }) }),
  )
  if (outcome._tag === 'Failure') return yield* Effect.fail(outcome.failure)
  if (stopped !== 0) return yield* new RemoteTestFailure({ message: `SSH cleanup returned ${stopped}`, hint: sshHint })
  const result = outcome.success
  yield* Console.error(
    `[remote] ${result.worker} ${result.timedOut ? 'timed out' : `exit ${result.exitCode}`} in ${((performance.now() - started) / 1000).toFixed(1)}s (snapshot + run)`,
  )
  if (result.exitCode !== 0 && result.summary.length > 0) yield* Console.error(`Failure summary:\n${result.summary.join('\n')}`)
  return result.exitCode
})

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)
NodeRuntime.runMain(
  program.pipe(
    Effect.scoped,
    Effect.tap(code =>
      Effect.sync(() => {
        process.exitCode = code
      }),
    ),
    Effect.tapError(error => Console.error('hint' in error ? `${error.message}\n${error.hint}` : `${error.message}\n${sshHint}`)),
    Effect.provide(platform),
  ),
  { disableErrorReporting: true },
)
