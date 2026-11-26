import { Host } from '@maocode/host'
import { Duration, Effect, Exit, FileSystem, Fiber, Option, Path, Queue, Schedule, Schema, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Socket } from 'effect/socket'
import type { CommandResult } from './contracts.ts'
import { type CoordinatorMessage, CoordinatorMessageJson, type FileEntry, type WorkerMessage, WorkerMessageJson } from './protocol.ts'
import { commandOutputLimit, runProcess, runTestFile } from './run-process.ts'
import { defaultWorkerCacheLimits, pruneWorkerCache } from './worker-cache.ts'

export class WorkerError extends Schema.TaggedError<WorkerError>()('WorkerError', {
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Read the worker log for the failing step, fix its environment (checkout, toolchain, coordinator URL), then restart the worker.'),
    ),
  ),
}) {}

export interface WorkerOptions {
  readonly url: string
  readonly token: string
  readonly workerId: string
  /** Blob cache and per-snapshot run directories live here; never shared with the coordinator. */
  readonly homeDirectory: string
  readonly slots?: number | undefined
  /** Tools this worker advertises; the planner only assigns shards to a worker advertising the required tool. */
  readonly tools?: ReadonlyArray<string> | undefined
  /** Tags `fleet.run { labels }` matches (`gpu`, `region=eu`); a provisioned machine carries its spec's labels. */
  readonly labels?: ReadonlyArray<string> | undefined
  /** Node executable for test files; defaults to this process's. */
  readonly execPath?: string | undefined
  /** Runs once the coordinator accepted the worker: a caller's ready signal (`mao worker join` prints it). */
  readonly onJoined?: Effect.Effect<void> | undefined
  /** Observes each frame the coordinator sends, for progress lines and tests; never changes the work. */
  readonly onMessage?: ((message: CoordinatorMessage) => Effect.Effect<void>) | undefined
  /** Bounds the blob cache and snapshot directories, applied at start (defaults: 2 GiB, 20 snapshots). */
  readonly cache?: { readonly maxBytes?: number | undefined; readonly maxRuns?: number | undefined } | undefined
}

const encodeOutbound = Schema.encodeSync(WorkerMessageJson)
const decodeInbound = Schema.decodeUnknownExit(CoordinatorMessageJson)

const toWorkerError = (error: { readonly message: string }) => new WorkerError({ message: error.message })

/** A worker daemon: dials out to the coordinator, enrolls, then serves snapshot syncs, shard runs and commands until the socket closes. */
export const runWorker = Effect.fn('fleet worker serve')(function* (options: WorkerOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const blobDirectory = path.join(options.homeDirectory, 'blobs')
  const runDirectory = path.join(options.homeDirectory, 'runs')
  /** Manifest entries and `cwd` are caller-controlled: resolve them and refuse anything that lands outside the root. */
  const resolveInside = (root: string, relative: string) => {
    const joined = path.join(root, relative)
    const back = path.relative(root, joined)
    return back === '' || (!back.startsWith('..') && !path.isAbsolute(back)) ? joined : undefined
  }
  yield* fs.makeDirectory(blobDirectory, { recursive: true }).pipe(Effect.mapError(toWorkerError))
  yield* pruneWorkerCache({
    blobDirectory,
    runDirectory,
    limits: { maxBytes: options.cache?.maxBytes ?? defaultWorkerCacheLimits.maxBytes, maxRuns: options.cache?.maxRuns ?? defaultWorkerCacheLimits.maxRuns },
  }).pipe(Effect.mapError(toWorkerError))
  const cached = new Set(yield* fs.readDirectory(blobDirectory).pipe(Effect.mapError(toWorkerError)))
  const manifests = new Map<string, ReadonlyArray<FileEntry>>()

  const socket = yield* Socket.makeWebSocket(options.url)
  const pull = yield* Socket.readerString(socket).pipe(
    Effect.mapError(error => new WorkerError({ message: `cannot reach coordinator at ${options.url}: ${error.message}` })),
  )
  const writer = yield* socket.writer
  // audit-justified unbounded-queue: the coordinator waits for each reply (Ready, ShardDone, CommandDone), so few frames are in flight; the socket reader must not drop one
  const inbox = yield* Queue.unbounded<CoordinatorMessage>()
  const receive = pull.pipe(
    Effect.flatMap(frames =>
      Effect.sync(() => {
        for (const frame of frames) {
          const decoded = decodeInbound(frame)
          if (Exit.isSuccess(decoded)) Queue.offerUnsafe(inbox, decoded.value)
        }
      }),
    ),
    Effect.forever,
    Effect.ignore,
  )
  const send = (message: WorkerMessage) => writer.write(encodeOutbound(message)).pipe(Effect.mapError(toWorkerError))

  yield* send({
    _tag: 'Hello',
    token: options.token,
    workerId: options.workerId,
    capabilities: {
      cpus: navigator.hardwareConcurrency,
      slots: options.slots ?? 1,
      tools: [...(options.tools ?? ['node'])],
      platform: (yield* Host).platform,
      streams: true,
      ...(options.labels === undefined || options.labels.length === 0 ? {} : { labels: [...options.labels] }),
    },
    cachedBlobs: [...cached],
  })
  const welcome = yield* Effect.raceFirst(
    Queue.take(inbox),
    Effect.andThen(receive, Effect.fail(new WorkerError({ message: 'coordinator closed the connection before Welcome' }))),
  )
  if (welcome._tag === 'Denied') return yield* new WorkerError({ message: `enrollment denied: ${welcome.reason}` })
  if (welcome._tag !== 'Welcome') return yield* new WorkerError({ message: `expected Welcome, got ${welcome._tag}` })
  if (options.onJoined !== undefined) yield* options.onJoined
  yield* Effect.forkScoped(send({ _tag: 'Heartbeat' }).pipe(Effect.ignore, Effect.repeat(Schedule.spaced(welcome.heartbeatMs))))

  const materialize = Effect.fn('worker materialize')(function* (snapshotId: string, manifest: ReadonlyArray<FileEntry>) {
    const root = path.join(runDirectory, snapshotId)
    // An empty workspace is a valid snapshot: its run directory still has to exist, or a command in it fails to start.
    yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.mapError(toWorkerError))
    yield* Effect.forEach(
      manifest,
      entry => {
        const target = resolveInside(root, entry.path)
        if (target === undefined) return Effect.fail(new WorkerError({ message: `manifest path ${entry.path} escapes the run directory` }))
        return fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(
          Effect.andThen(fs.link(path.join(blobDirectory, entry.hash), target)),
          Effect.catchIf(
            error => error.reason._tag === 'AlreadyExists',
            () => Effect.void,
          ),
          Effect.mapError(toWorkerError),
        )
      },
      { concurrency: 16, discard: true },
    )
  })

  const commandDirectory = (snapshotId: string, cwd: string) => resolveInside(path.join(runDirectory, snapshotId), cwd)

  const handleFrame = (message: CoordinatorMessage): Effect.Effect<void, WorkerError, ChildProcessSpawner.ChildProcessSpawner> => {
    switch (message._tag) {
      case 'Prepare':
        return Effect.suspend(() => {
          manifests.set(message.snapshotId, message.manifest)
          const missing = [...new Set(message.manifest.map(entry => entry.hash))].filter(hash => !cached.has(hash))
          return send({ _tag: 'Need', requestId: message.requestId, missing })
        })
      case 'Blobs':
        return Effect.gen(function* () {
          const manifest = manifests.get(message.snapshotId)
          if (manifest === undefined) return yield* new WorkerError({ message: `Blobs for unknown snapshot ${message.snapshotId}; send Prepare first` })
          const hashed = yield* Effect.forEach(message.blobs, blob => Effect.map(digest.digestHex(Digest.sha256, blob.content), hash => ({ blob, hash })), {
            concurrency: 16,
          })
          const first = hashed.find(entry => entry.hash !== entry.blob.hash)
          if (first !== undefined) return yield* new WorkerError({ message: `blob ${first.blob.hash} does not match its hash` })
          yield* Effect.forEach(message.blobs, blob => fs.writeFile(path.join(blobDirectory, blob.hash), blob.content).pipe(Effect.mapError(toWorkerError)), {
            concurrency: 16,
            discard: true,
          })
          for (const blob of message.blobs) cached.add(blob.hash)
          yield* materialize(message.snapshotId, manifest)
          yield* send({ _tag: 'Ready', requestId: message.requestId })
        })
      case 'RunShard':
        return Effect.gen(function* () {
          const directory = path.join(runDirectory, message.snapshotId)
          const results = yield* Effect.forEach(
            message.files,
            file => runTestFile({ directory, path: file, ranOn: options.workerId, execPath: options.execPath }),
            { concurrency: options.slots ?? 1 },
          )
          yield* send({ _tag: 'ShardDone', requestId: message.requestId, results })
        })
      case 'RunCommand':
        return Effect.gen(function* () {
          const directory = commandDirectory(message.snapshotId, message.cwd)
          if (directory === undefined)
            return yield* send({
              _tag: 'Failed',
              requestId: message.requestId,
              message: `cwd ${message.cwd} is outside the workspace snapshot; use a relative path inside it`,
            })
          const outcome = yield* runProcess({
            command: message.command,
            directory,
            shell: true,
            timeoutMs: message.timeoutMs,
            outputLimit: commandOutputLimit,
          })
          const result: CommandResult = {
            command: message.command,
            cwd: message.cwd,
            status: outcome.status,
            exitCode: outcome.exitCode,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
            durationMs: outcome.durationMs,
            ranOn: options.workerId,
          }
          yield* send({ _tag: 'CommandDone', requestId: message.requestId, result })
        })
      case 'RunStream':
        return Effect.scoped(
          Effect.gen(function* () {
            const requestId = message.requestId
            const directory = commandDirectory(message.snapshotId, message.cwd)
            if (directory === undefined)
              return yield* send({
                _tag: 'Failed',
                requestId,
                message: `cwd ${message.cwd} is outside the workspace snapshot; use a relative path inside it`,
              })
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const spawned = yield* Effect.result(
              spawner.spawn(
                ChildProcess.make(message.binary, message.args, {
                  cwd: directory,
                  env: Object.fromEntries(Object.entries(message.env).map(([name, value]) => [name, value ?? undefined])),
                  extendEnv: true,
                  stdin: message.stdin === null ? 'ignore' : 'pipe',
                  stdout: 'pipe',
                  stderr: 'pipe',
                  forceKillAfter: '1 second',
                }),
              ),
            )
            if (spawned._tag === 'Failure')
              return yield* send({ _tag: 'Failed', requestId, message: `could not start ${message.binary}: ${spawned.failure.message}` })
            const handle = spawned.success
            const forward = (stream: Stream.Stream<Uint8Array, unknown>, name: 'stdout' | 'stderr') =>
              stream.pipe(
                Stream.decodeText(),
                Stream.runForEach(text => send({ _tag: 'Output', requestId, stream: name, text })),
                Effect.ignore,
              )
            // Writing stdin and draining both pipes concurrently: a program that writes before it reads must not fill a pipe.
            const finished = Effect.all(
              [
                Effect.result(handle.exitCode),
                forward(handle.stdout, 'stdout'),
                forward(handle.stderr, 'stderr'),
                message.stdin === null ? Effect.void : Stream.run(Stream.make(new TextEncoder().encode(message.stdin)), handle.stdin).pipe(Effect.ignore),
              ],
              { concurrency: 'unbounded' },
            )
            const completed =
              message.timeoutMs === undefined ? Option.some(yield* finished) : yield* Effect.timeoutOption(finished, Duration.millis(message.timeoutMs))
            const exit = Option.match(completed, {
              onNone: () => ({ exitCode: null, timedOut: true }),
              onSome: ([exited]) => ({ exitCode: exited._tag === 'Success' ? Number(exited.success) : null, timedOut: false }),
            })
            // `signal` stays null: Effect's process handle reports a killed child as a failed exit code, not a signal name.
            yield* send({ _tag: 'StreamDone', requestId, exitCode: exit.exitCode, signal: null, timedOut: exit.timedOut })
          }),
        )
      case 'Welcome':
      case 'Denied':
      case 'Cancel':
        return Effect.void
    }
  }

  /** Every frame first reaches the observer (a progress line, a test's signal), then the worker's own handling. */
  const handle = (message: CoordinatorMessage): Effect.Effect<void, WorkerError, ChildProcessSpawner.ChildProcessSpawner> =>
    Effect.andThen(
      options.onMessage === undefined ? Effect.void : options.onMessage(message),
      Effect.suspend(() => handleFrame(message)),
    )

  const replyFailure = (message: CoordinatorMessage) => (error: WorkerError) =>
    'requestId' in message ? send({ _tag: 'Failed', requestId: message.requestId, message: error.message }) : Effect.void

  /** Programs a `RunStream` request started, so a `Cancel` can interrupt one: closing its scope kills the process group. */
  const running = new Map<string, Fiber.Fiber<void, unknown>>()

  const serve = Queue.take(inbox).pipe(
    Effect.flatMap(message =>
      message._tag === 'Cancel'
        ? Effect.gen(function* () {
            // The observer sees every frame the coordinator sends, a cancel included (a test's signal, a progress line).
            if (options.onMessage !== undefined) yield* options.onMessage(message)
            const fiber = running.get(message.requestId)
            if (fiber === undefined) return
            running.delete(message.requestId)
            yield* Fiber.interrupt(fiber)
          })
        : Effect.gen(function* () {
            const requestId = 'requestId' in message ? message.requestId : undefined
            const fiber = yield* Effect.forkScoped(
              handle(message).pipe(
                Effect.catch(replyFailure(message)),
                Effect.ensuring(requestId === undefined ? Effect.void : Effect.sync(() => running.delete(requestId))),
              ),
            )
            if (message._tag !== 'RunStream') return
            running.set(message.requestId, fiber)
            // A request that already failed (an escaping cwd) needs no cancel: do not keep its finished fiber around.
            if (fiber.pollUnsafe() !== undefined) running.delete(message.requestId)
          }),
    ),
    Effect.forever,
  )
  yield* Effect.raceFirst(serve, receive)
})
