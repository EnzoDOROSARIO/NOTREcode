import { Host } from '@maocode/host'
import { Effect, Exit, FileSystem, Path, Queue, Schedule, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcessSpawner } from 'effect/process'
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
      case 'Welcome':
      case 'Denied':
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

  const serve = Queue.take(inbox).pipe(
    Effect.flatMap(message => Effect.forkScoped(handle(message).pipe(Effect.catch(replyFailure(message))))),
    Effect.forever,
  )
  yield* Effect.raceFirst(serve, receive)
})
