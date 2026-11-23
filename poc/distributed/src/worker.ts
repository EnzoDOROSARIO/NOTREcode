import { Effect, Exit, FileSystem, Path, Queue, Schedule, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import type { ChildProcessSpawner } from 'effect/process'
import { Socket } from 'effect/socket'
import { type CoordinatorMessage, CoordinatorMessageJson, type FileEntry, type WorkerMessage, WorkerMessageJson } from './protocol.ts'
import { runTestFiles } from './run-test-files.ts'

export class WorkerError extends Schema.TaggedError<WorkerError>()('WorkerError', { message: Schema.String }) {}

export interface WorkerOptions {
  readonly url: string
  readonly token: string
  readonly workerId: string
  /** Blob cache and per-snapshot run directories live here; never shared with the coordinator. */
  readonly homeDirectory: string
  readonly slots: number
}

const encodeOutbound = Schema.encodeSync(WorkerMessageJson)
const decodeInbound = Schema.decodeUnknownExit(CoordinatorMessageJson)

const toWorkerError = (error: { readonly message: string }) => new WorkerError({ message: error.message })

/** A worker daemon: dials out to the coordinator, enrolls, then serves snapshot syncs and shard runs until the socket closes. */
export const runWorker = Effect.fn('worker serve')(function* (options: WorkerOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const blobDirectory = path.join(options.homeDirectory, 'blobs')
  const runDirectory = path.join(options.homeDirectory, 'runs')
  yield* fs.makeDirectory(blobDirectory, { recursive: true }).pipe(Effect.mapError(toWorkerError))
  const cached = new Set(yield* fs.readDirectory(blobDirectory).pipe(Effect.mapError(toWorkerError)))
  const manifests = new Map<string, ReadonlyArray<FileEntry>>()

  const socket = yield* Socket.makeWebSocket(options.url)
  const pull = yield* Socket.readerString(socket).pipe(
    Effect.mapError(error => new WorkerError({ message: `cannot reach coordinator at ${options.url}: ${error.message}` })),
  )
  const writer = yield* socket.writer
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
    capabilities: { cpus: navigator.hardwareConcurrency, slots: options.slots, tools: ['node'], platform: process.platform },
    cachedBlobs: [...cached],
  })
  const welcome = yield* Effect.raceFirst(
    Queue.take(inbox),
    Effect.andThen(receive, Effect.fail(new WorkerError({ message: 'coordinator closed the connection before Welcome' }))),
  )
  if (welcome._tag === 'Denied') return yield* new WorkerError({ message: `enrollment denied: ${welcome.reason}` })
  if (welcome._tag !== 'Welcome') return yield* new WorkerError({ message: `expected Welcome, got ${welcome._tag}` })
  yield* Effect.forkScoped(send({ _tag: 'Heartbeat' }).pipe(Effect.ignore, Effect.repeat(Schedule.spaced(welcome.heartbeatMs))))

  const materialize = Effect.fn('worker materialize')(function* (snapshotId: string, manifest: ReadonlyArray<FileEntry>) {
    const root = path.join(runDirectory, snapshotId)
    yield* Effect.forEach(
      manifest,
      entry => {
        const target = path.join(root, entry.path)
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

  const handle = (message: CoordinatorMessage): Effect.Effect<void, WorkerError, ChildProcessSpawner.ChildProcessSpawner> => {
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
          if (manifest === undefined) return yield* new WorkerError({ message: `Blobs for unknown snapshot ${message.snapshotId}` })
          for (const blob of message.blobs) {
            if ((yield* digest.digestHex(Digest.sha256, blob.content)) !== blob.hash)
              return yield* new WorkerError({ message: `blob ${blob.hash} does not match its hash` })
          }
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
          const results = yield* runTestFiles({
            directory: path.join(runDirectory, message.snapshotId),
            paths: message.files,
            slots: options.slots,
            ranOn: options.workerId,
          })
          yield* send({ _tag: 'ShardDone', requestId: message.requestId, results })
        })
      case 'Welcome':
      case 'Denied':
        return Effect.void
    }
  }

  const replyFailure = (message: CoordinatorMessage) => (error: WorkerError) =>
    'requestId' in message ? send({ _tag: 'Failed', requestId: message.requestId, message: error.message }) : Effect.void

  const serve = Queue.take(inbox).pipe(
    Effect.flatMap(message => Effect.forkScoped(handle(message).pipe(Effect.catch(replyFailure(message))))),
    Effect.forever,
  )
  yield* Effect.raceFirst(serve, receive)
})
