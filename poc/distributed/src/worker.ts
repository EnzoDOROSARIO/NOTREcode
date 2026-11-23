import { cpus } from 'node:os'
import { link, mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Deferred, Effect, Exit, Queue, Schedule, Schema } from 'effect'
import { WebSocket } from 'ws'
import { type CoordinatorMessage, CoordinatorMessageJson, type FileEntry, type WorkerMessage, WorkerMessageJson } from './protocol.ts'
import { runTestFiles } from './run-test-files.ts'
import { sha256 } from './snapshot.ts'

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

const fsTry = <A>(evaluate: () => Promise<A>) => Effect.tryPromise({ try: evaluate, catch: error => new WorkerError({ message: String(error) }) })

const connect = (url: string) =>
  Effect.acquireRelease(
    Effect.callback<WebSocket, WorkerError>(resume => {
      const socket = new WebSocket(url, { maxPayload: 256 * 1024 * 1024 })
      socket.once('open', () => resume(Effect.succeed(socket)))
      socket.once('error', error => resume(Effect.fail(new WorkerError({ message: `cannot reach coordinator at ${url}: ${error.message}` }))))
    }),
    socket => Effect.sync(() => socket.close()),
  )

/** A worker daemon: dials out to the coordinator, enrolls, then serves snapshot syncs and shard runs until the socket closes. */
export const runWorker = Effect.fn('worker serve')(function* (options: WorkerOptions) {
  const blobDirectory = join(options.homeDirectory, 'blobs')
  const runDirectory = join(options.homeDirectory, 'runs')
  yield* fsTry(() => mkdir(blobDirectory, { recursive: true }))
  const cached = new Set(yield* fsTry(() => readdir(blobDirectory)))
  const manifests = new Map<string, ReadonlyArray<FileEntry>>()

  const socket = yield* connect(options.url)
  const inbox = yield* Queue.unbounded<CoordinatorMessage>()
  const closed = yield* Deferred.make<void>()
  socket.on('message', data => {
    const decoded = decodeInbound(String(data))
    if (Exit.isSuccess(decoded)) Queue.offerUnsafe(inbox, decoded.value)
  })
  socket.on('close', () => Deferred.doneUnsafe(closed, Effect.void))
  const send = (message: WorkerMessage) => Effect.sync(() => socket.send(encodeOutbound(message)))

  yield* send({
    _tag: 'Hello',
    token: options.token,
    workerId: options.workerId,
    capabilities: { cpus: cpus().length, slots: options.slots, tools: ['node'], platform: process.platform },
    cachedBlobs: [...cached],
  })
  const welcome = yield* Queue.take(inbox)
  if (welcome._tag === 'Denied') return yield* new WorkerError({ message: `enrollment denied: ${welcome.reason}` })
  if (welcome._tag !== 'Welcome') return yield* new WorkerError({ message: `expected Welcome, got ${welcome._tag}` })
  yield* Effect.forkScoped(send({ _tag: 'Heartbeat' }).pipe(Effect.repeat(Schedule.spaced(welcome.heartbeatMs))))

  const materialize = Effect.fn('worker materialize')(function* (snapshotId: string, manifest: ReadonlyArray<FileEntry>) {
    const root = join(runDirectory, snapshotId)
    yield* Effect.forEach(
      manifest,
      entry =>
        fsTry(async () => {
          const target = join(root, entry.path)
          await mkdir(dirname(target), { recursive: true })
          await link(join(blobDirectory, entry.hash), target).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'EEXIST') throw error
          })
        }),
      { concurrency: 16, discard: true },
    )
  })

  const handle = (message: CoordinatorMessage): Effect.Effect<void, WorkerError> => {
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
          const corrupt = message.blobs.find(blob => sha256(blob.content) !== blob.hash)
          if (corrupt !== undefined) return yield* new WorkerError({ message: `blob ${corrupt.hash} does not match its hash` })
          yield* Effect.forEach(message.blobs, blob => fsTry(() => writeFile(join(blobDirectory, blob.hash), blob.content)), { concurrency: 16, discard: true })
          for (const blob of message.blobs) cached.add(blob.hash)
          yield* materialize(message.snapshotId, manifest)
          yield* send({ _tag: 'Ready', requestId: message.requestId })
        })
      case 'RunShard':
        return Effect.gen(function* () {
          const results = yield* runTestFiles({
            directory: join(runDirectory, message.snapshotId),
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
  yield* Effect.raceFirst(serve, Deferred.await(closed))
})
