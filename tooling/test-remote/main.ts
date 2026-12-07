import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel, type KernelShape } from '@maocode/kernel'
import { Config, Console, Effect, FileSystem, Layer, Path, type PlatformError, Stdio, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { build } from 'rolldown'
import { fleetAwaitWorker, fleetDrain, fleetEnroll, fleetPlugin, makeCoordinator } from '../../plugins/fleet/src/index.ts'
import { RemoteTestFailure, runOnWorker } from './runner.ts'
import {
  mergeShardRuns,
  planShards,
  prefixLines,
  shardArgs,
  type Shard,
  type ShardAssignment,
  type ShardFailure,
  type ShardRun,
  type UnconnectedWorker,
} from './shards.ts'
import { parseRemoteWorkers, type RemoteWorker } from './worker.ts'

const usage = 'Usage: pnpm run test:remote -- <system|acceptance> [file filters]'
const sshHint = 'Check BatchMode SSH and reverse forwarding, then check the worker setup in verification/README.md.'

const gitIgnoredInventory = Effect.fn('remote tests inventory')(function* (root: string) {
  const listing = yield* ChildProcess.make('jj', ['--no-pager', '--color=never', 'file', 'list', '-T', 'if(file_type == "file", path ++ "\\0")'], {
    cwd: root,
    stderr: 'inherit',
  })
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

/** One enrolled worker: its SSH connection stays open for the whole run, carrying the reverse tunnel its worker dials. */
interface Connection {
  readonly worker: RemoteWorker
  readonly ssh: ChildProcessSpawner.ChildProcessHandle
}

type ShardedRun =
  | { readonly _tag: 'Ran'; readonly run: ShardRun }
  | { readonly _tag: 'Nothing ran'; readonly shard: Shard; readonly workerId: string; readonly message: string }

const errorReason = (error: unknown) => {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message
  return String(error)
}

/** Enrolls one worker, opens its SSH connection and waits for it to join, or says why it never did. */
const connect = Effect.fn('remote tests connect')(function* (input: {
  readonly worker: RemoteWorker
  readonly kernel: KernelShape
  readonly source: Uint8Array
}) {
  const enrollment = yield* input.kernel.invoke(fleetEnroll, { workerId: input.worker.workerId })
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
      input.worker.sshTarget,
      bootstrap({ port, workerId: input.worker.workerId }),
    ],
    { stdin: Stream.make(new TextEncoder().encode(`${enrollment.token}\n`), input.source), stdout: 'inherit', stderr: 'inherit', forceKillAfter: '2 seconds' },
  )
  const joined = yield* Effect.raceFirst(
    input.kernel.invoke(fleetAwaitWorker, { workerId: input.worker.workerId, timeoutMs: 25_000 }),
    ssh.exitCode.pipe(Effect.flatMap(code => new RemoteTestFailure({ message: `SSH ended before the worker joined (exit ${code})`, hint: sshHint }))),
  )
  if (!joined.labels.includes('heavy-tests')) return yield* new RemoteTestFailure({ message: 'the worker did not advertise heavy-tests', hint: sshHint })
  return ssh
})

/**
 * Runs one shard on its planned worker, moving it to another connected worker when the connection fails mid-run: a test
 * failure is the shard's answer, a transport failure is the worker's, and only the second one retries elsewhere.
 */
const runShard = Effect.fn('remote tests shard')(function* (input: {
  readonly assignment: ShardAssignment
  readonly candidates: ReadonlyArray<Connection>
  readonly project: string
  readonly files: ReadonlyArray<string>
  readonly kernel: KernelShape
  readonly root: string
  readonly stdio: Stdio.Stdio
}): Effect.fn.Return<ShardedRun, PlatformError.PlatformError> {
  const planned = input.candidates.find(connection => connection.worker.workerId === input.assignment.workerId)
  const order = planned === undefined ? input.candidates : [planned, ...input.candidates.filter(candidate => candidate !== planned)]
  let message = 'no worker was connected'
  for (const connection of order) {
    const prefix = `[${connection.worker.workerId}] `
    const out = prefixLines({ prefix, write: text => Stream.run(Stream.make(text), input.stdio.stdout({ endOnDone: false })) })
    const err = prefixLines({ prefix, write: text => Stream.run(Stream.make(text), input.stdio.stderr({ endOnDone: false })) })
    const started = performance.now()
    const outcome = yield* runOnWorker({
      kernel: input.kernel,
      command: {
        workerId: connection.worker.workerId,
        workspace: input.root,
        binary: 'bash',
        args: ['tooling/test-remote/worker.sh', input.project, ...shardArgs(input.assignment.shard), ...input.files],
        env: { MAOCODE_ENROLLMENT_TOKEN: null },
        timeoutMs: 30 * 60_000,
      },
      stdout: out.write,
      stderr: err.write,
    }).pipe(Effect.result)
    yield* out.flush()
    yield* err.flush()
    if (outcome._tag === 'Failure') {
      message = `${connection.worker.workerId}: ${errorReason(outcome.failure)}`
      yield* Console.error(
        `[remote] shard ${input.assignment.shard.index}/${input.assignment.shard.total} lost ${connection.worker.workerId}: ${errorReason(outcome.failure)}`,
      )
      continue
    }
    const result = outcome.success
    return {
      _tag: 'Ran',
      run: {
        workerId: connection.worker.workerId,
        shard: input.assignment.shard,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        seconds: (performance.now() - started) / 1000,
        transcript: result.transcript,
        reroutedFrom: connection.worker.workerId === input.assignment.workerId ? undefined : input.assignment.workerId,
      },
    }
  }
  return { _tag: 'Nothing ran', shard: input.assignment.shard, workerId: input.assignment.workerId, message }
})

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const argv = yield* stdio.args
  const [project, ...files] = argv[0] === '--' ? argv.slice(1) : argv
  if (project === '--help' || project === '-h') return yield* Console.log(usage).pipe(Effect.as(0))
  if ((project !== 'system' && project !== 'acceptance') || files.some(file => file.startsWith('-')))
    return yield* new RemoteTestFailure({ message: 'choose system or acceptance and pass only file filters', hint: usage })
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const root = path.resolve('.')
  const configured = yield* Config.all({
    workers: Config.String('MAOCODE_TEST_REMOTE_WORKERS').pipe(Config.withDefault('')),
    worker: Config.String('MAOCODE_TEST_REMOTE_WORKER').pipe(Config.withDefault('')),
    ssh: Config.String('MAOCODE_TEST_REMOTE_SSH').pipe(Config.withDefault('')),
  })
  // The one file that carries the same list: untracked, so which machines a run reaches never lands in the repository.
  const workersFile = path.join(root, '.maocode/test-workers.json')
  const file = (yield* fs.exists(workersFile)) ? yield* fs.readFileString(workersFile) : undefined
  const parsed = parseRemoteWorkers({ workers: configured.workers, worker: configured.worker, ssh: configured.ssh, file })
  if (parsed._tag !== 'Workers') return yield* new RemoteTestFailure({ message: parsed.message, hint: parsed.hint })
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

  // Every worker enrolls and joins before any shard is planned, so a machine that cannot be reached costs a message
  // instead of a shard: the plan covers the workers that answered, and no file is skipped.
  const unconnected: Array<UnconnectedWorker> = []
  const connections: Array<Connection> = []
  for (const worker of parsed.workers) {
    const outcome = yield* connect({ worker, kernel, source }).pipe(Effect.result)
    if (outcome._tag === 'Success') connections.push({ worker, ssh: outcome.success })
    else {
      unconnected.push({ workerId: worker.workerId, message: errorReason(outcome.failure) })
      yield* Console.error(`[remote] ${worker.workerId} did not connect: ${errorReason(outcome.failure)}`)
    }
  }
  if (connections.length === 0) {
    for (const worker of parsed.workers) yield* kernel.invoke(fleetDrain, { workerId: worker.workerId, timeoutMs: 0, confirm: true }).pipe(Effect.ignore)
    return yield* new RemoteTestFailure({ message: 'no worker connected', hint: sshHint })
  }
  const assignments = planShards(connections.map(connection => connection.worker))
  yield* Console.error(
    `[remote] ${project} on ${connections.map(connection => connection.worker.workerId).join(', ')}; syncing ${inventory.length} workspace paths`,
  )
  const started = performance.now()
  const outcomes = yield* Effect.forEach(assignments, assignment => runShard({ assignment, candidates: connections, project, files, kernel, root, stdio }), {
    concurrency: 'unbounded',
  })
  yield* Effect.forEach(
    connections,
    connection => kernel.invoke(fleetDrain, { workerId: connection.worker.workerId, timeoutMs: 0, confirm: true }).pipe(Effect.ignore),
    {
      concurrency: 'unbounded',
    },
  )
  const stopped = yield* Effect.forEach(
    connections,
    connection =>
      connection.ssh.exitCode.pipe(
        Effect.timeoutOrElse({ duration: '10 seconds', orElse: () => new RemoteTestFailure({ message: 'worker did not stop after drain', hint: sshHint }) }),
        Effect.map(code => ({ workerId: connection.worker.workerId, code })),
        Effect.result,
      ),
    { concurrency: 'unbounded' },
  )
  const runs = outcomes.flatMap(outcome => (outcome._tag === 'Ran' ? [outcome.run] : []))
  const failures: Array<ShardFailure> = outcomes.flatMap(outcome =>
    outcome._tag === 'Nothing ran' ? [{ shard: outcome.shard, workerId: outcome.workerId, message: outcome.message }] : [],
  )
  const merged = mergeShardRuns({ project, runs, failures, unconnected })
  for (const line of merged.lines) yield* Console.error(line)
  yield* Console.error(
    `[remote] ${runs.length} shard${runs.length === 1 ? '' : 's'} in ${((performance.now() - started) / 1000).toFixed(1)}s (parallel, snapshot + run)`,
  )
  for (const worker of stopped) {
    if (worker._tag === 'Failure') return yield* new RemoteTestFailure({ message: `${errorReason(worker.failure)}`, hint: sshHint })
    if (worker.success.code !== 0)
      return yield* new RemoteTestFailure({ message: `SSH cleanup on ${worker.success.workerId} returned ${worker.success.code}`, hint: sshHint })
  }
  return merged.exitCode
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
