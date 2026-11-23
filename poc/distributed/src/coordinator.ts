import { randomBytes, randomUUID } from 'node:crypto'
import { Deferred, Effect, Exit, PubSub, Schedule, Schema } from 'effect'
import { WebSocketServer, type WebSocket } from 'ws'
import { type CoordinatorMessage, CoordinatorMessageJson, type TestResult, type WorkerCapabilities, type WorkerMessage, WorkerMessageJson } from './protocol.ts'
import type { Snapshot } from './snapshot.ts'

export class LeaseExpired extends Schema.TaggedError<LeaseExpired>()('LeaseExpired', {
  workerId: Schema.String,
  silentForMs: Schema.Number,
}) {}

export class WorkerUnavailable extends Schema.TaggedError<WorkerUnavailable>()('WorkerUnavailable', {
  workerId: Schema.String,
  message: Schema.String,
}) {}

export type CoordinatorEvent =
  | { readonly _tag: 'WorkerJoined'; readonly workerId: string }
  | { readonly _tag: 'EnrollmentDenied'; readonly workerId: string; readonly reason: string }
  | { readonly _tag: 'SnapshotSynced'; readonly workerId: string; readonly snapshotId: string; readonly blobs: number; readonly bytes: number }
  | { readonly _tag: 'ShardDispatched'; readonly workerId: string; readonly shard: number; readonly attempt: number }
  | { readonly _tag: 'WorkerLost'; readonly workerId: string; readonly reason: string }
  | { readonly _tag: 'ShardRescheduled'; readonly fromWorkerId: string; readonly shard: number; readonly attempt: number }
  | { readonly _tag: 'StaleReplyRejected'; readonly workerId: string; readonly requestId: string }

export interface WorkerInfo {
  readonly id: string
  readonly capabilities: WorkerCapabilities
  readonly cachedBlobs: ReadonlySet<string>
}

interface WorkerSession extends WorkerInfo {
  readonly socket: WebSocket
  readonly cachedBlobs: Set<string>
  readonly pending: Map<string, Deferred.Deferred<WorkerMessage, WorkerUnavailable>>
  lastHeardAt: number
  status: 'live' | 'lost'
}

export interface SyncStats {
  readonly workerId: string
  readonly blobs: number
  readonly bytes: number
}

export interface CoordinatorOptions {
  readonly port?: number
  /** A worker that stays silent this long loses every lease it holds; its work is rescheduled. */
  readonly leaseTtlMs: number
  readonly heartbeatMs: number
}

const encodeOutbound = Schema.encodeSync(CoordinatorMessageJson)
const decodeInbound = Schema.decodeUnknownExit(WorkerMessageJson)

/**
 * Accepts outbound worker connections, enrolls them with short-lived tokens and leases work to them.
 * A lease is renewed by any message from the worker; socket close is deliberately not trusted as a failure signal,
 * because a partitioned or frozen worker keeps its socket open.
 */
export const makeCoordinator = Effect.fn('coordinator start')(function* (options: CoordinatorOptions) {
  const events = yield* PubSub.unbounded<CoordinatorEvent>()
  const sessions = new Map<string, WorkerSession>()
  const tokens = new Map<string, number>()
  const publish = (event: CoordinatorEvent) => PubSub.publishUnsafe(events, event)

  const send = (socket: WebSocket, message: CoordinatorMessage) => socket.send(encodeOutbound(message))

  const markLost = (session: WorkerSession, reason: string) => {
    if (session.status === 'lost') return
    session.status = 'lost'
    session.socket.terminate()
    for (const pending of session.pending.values()) Deferred.doneUnsafe(pending, Effect.fail(new WorkerUnavailable({ workerId: session.id, message: reason })))
    session.pending.clear()
    publish({ _tag: 'WorkerLost', workerId: session.id, reason })
  }

  const enroll = (socket: WebSocket, message: Extract<WorkerMessage, { _tag: 'Hello' }>): WorkerSession | undefined => {
    const expiresAt = tokens.get(message.token)
    const existing = sessions.get(message.workerId)
    const reason =
      expiresAt === undefined || expiresAt < Date.now()
        ? 'enrollment token unknown or expired; ask the coordinator for a fresh one (fleet.enroll) and rejoin'
        : existing?.status === 'live'
          ? `worker id ${message.workerId} is already connected; start the worker with a unique id`
          : undefined
    if (reason !== undefined) {
      send(socket, { _tag: 'Denied', reason })
      socket.close()
      publish({ _tag: 'EnrollmentDenied', workerId: message.workerId, reason })
      return undefined
    }
    const session: WorkerSession = {
      id: message.workerId,
      capabilities: message.capabilities,
      socket,
      cachedBlobs: new Set(message.cachedBlobs),
      pending: new Map(),
      lastHeardAt: Date.now(),
      status: 'live',
    }
    sessions.set(session.id, session)
    send(socket, { _tag: 'Welcome', heartbeatMs: options.heartbeatMs })
    publish({ _tag: 'WorkerJoined', workerId: session.id })
    return session
  }

  const server = yield* Effect.acquireRelease(
    Effect.callback<WebSocketServer>(resume => {
      const created = new WebSocketServer({ port: options.port ?? 0, host: '127.0.0.1', maxPayload: 256 * 1024 * 1024 })
      created.once('listening', () => resume(Effect.succeed(created)))
    }),
    created =>
      Effect.callback<void>(resume => {
        for (const client of created.clients) client.terminate()
        created.close(() => resume(Effect.void))
      }),
  )

  server.on('connection', socket => {
    let session: WorkerSession | undefined
    socket.on('message', data => {
      const decoded = decodeInbound(String(data))
      if (Exit.isFailure(decoded)) {
        socket.close(1003, 'invalid message')
        return
      }
      const message = decoded.value
      if (session === undefined) {
        if (message._tag === 'Hello') session = enroll(socket, message)
        else socket.close(1008, 'send Hello with an enrollment token first')
        return
      }
      if (session.status === 'lost') return
      session.lastHeardAt = Date.now()
      if (message._tag === 'Heartbeat' || message._tag === 'Hello') return
      const pending = session.pending.get(message.requestId)
      if (pending === undefined) {
        publish({ _tag: 'StaleReplyRejected', workerId: session.id, requestId: message.requestId })
        return
      }
      session.pending.delete(message.requestId)
      Deferred.doneUnsafe(pending, Effect.succeed(message))
    })
  })

  const liveSession = (workerId: string) =>
    Effect.suspend(() => {
      const session = sessions.get(workerId)
      return session?.status === 'live' ? Effect.succeed(session) : Effect.fail(new WorkerUnavailable({ workerId, message: 'worker is not connected' }))
    })

  const watchLease = (session: WorkerSession) =>
    Effect.suspend(() => {
      const silentForMs = Date.now() - session.lastHeardAt
      if (silentForMs <= options.leaseTtlMs) return Effect.void
      markLost(session, `lease expired after ${silentForMs} ms of silence`)
      return Effect.fail(new LeaseExpired({ workerId: session.id, silentForMs }))
    }).pipe(Effect.repeat(Schedule.spaced(Math.max(10, Math.floor(options.leaseTtlMs / 5)))), Effect.andThen(Effect.never))

  /** One request to a worker, valid only while its lease holds. A reply that arrives after expiry finds no pending entry and is rejected. */
  const request = (session: WorkerSession, build: (requestId: string) => CoordinatorMessage) =>
    Effect.gen(function* () {
      const requestId = randomUUID()
      const reply = yield* Deferred.make<WorkerMessage, WorkerUnavailable>()
      session.pending.set(requestId, reply)
      send(session.socket, build(requestId))
      return yield* Effect.raceFirst(Deferred.await(reply), watchLease(session)).pipe(Effect.ensuring(Effect.sync(() => session.pending.delete(requestId))))
    })

  const unexpectedReply = (session: WorkerSession, reply: WorkerMessage) => {
    const message = reply._tag === 'Failed' ? reply.message : `unexpected ${reply._tag}`
    markLost(session, message)
    return new WorkerUnavailable({ workerId: session.id, message })
  }

  const syncSnapshot = Effect.fn('worker sync-snapshot')(function* (workerId: string, snapshot: Snapshot) {
    yield* Effect.annotateCurrentSpan({ workerId, snapshotId: snapshot.id, files: snapshot.manifest.length })
    const session = yield* liveSession(workerId)
    const need = yield* request(session, requestId => ({ _tag: 'Prepare', requestId, snapshotId: snapshot.id, manifest: snapshot.manifest }))
    if (need._tag !== 'Need') return yield* unexpectedReply(session, need)
    const blobs = yield* Effect.forEach(need.missing, hash => Effect.map(snapshot.readBlob(hash), content => ({ hash, content })), { concurrency: 16 })
    const ready = yield* request(session, requestId => ({ _tag: 'Blobs', requestId, snapshotId: snapshot.id, blobs }))
    if (ready._tag !== 'Ready') return yield* unexpectedReply(session, ready)
    for (const entry of snapshot.manifest) session.cachedBlobs.add(entry.hash)
    const stats: SyncStats = { workerId, blobs: blobs.length, bytes: blobs.reduce((total, blob) => total + blob.content.byteLength, 0) }
    publish({ _tag: 'SnapshotSynced', workerId, snapshotId: snapshot.id, blobs: stats.blobs, bytes: stats.bytes })
    yield* Effect.annotateCurrentSpan({ blobs: stats.blobs, bytes: stats.bytes })
    return stats
  })

  const runShard = Effect.fn('worker run-shard')(function* (input: {
    readonly workerId: string
    readonly snapshotId: string
    readonly shard: number
    readonly attempt: number
    readonly files: ReadonlyArray<string>
  }) {
    yield* Effect.annotateCurrentSpan({ workerId: input.workerId, shard: input.shard, attempt: input.attempt, files: input.files.length })
    const session = yield* liveSession(input.workerId)
    publish({ _tag: 'ShardDispatched', workerId: input.workerId, shard: input.shard, attempt: input.attempt })
    const done = yield* request(session, requestId => ({
      _tag: 'RunShard',
      requestId,
      snapshotId: input.snapshotId,
      leaseId: `${input.shard}:${input.attempt}`,
      files: input.files,
    }))
    if (done._tag !== 'ShardDone') return yield* unexpectedReply(session, done)
    const results: ReadonlyArray<TestResult> = done.results
    return results
  })

  const address = server.address()
  const liveCount = () => [...sessions.values()].filter(session => session.status === 'live').length

  return {
    url: `ws://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`,
    events,
    record: publish,
    issueEnrollmentToken: (ttlMs: number) =>
      Effect.sync(() => {
        const token = randomBytes(24).toString('hex')
        tokens.set(token, Date.now() + ttlMs)
        return token
      }),
    liveWorkers: Effect.sync((): ReadonlyArray<WorkerInfo> => [...sessions.values()].filter(session => session.status === 'live')),
    awaitWorkers: (count: number) => Effect.sync(liveCount).pipe(Effect.repeat({ until: live => live >= count, schedule: Schedule.spaced(20) }), Effect.asVoid),
    missingBytes: (workerId: string, snapshot: Snapshot) => {
      const cached = sessions.get(workerId)?.cachedBlobs
      return snapshot.manifest.filter(entry => !cached?.has(entry.hash)).reduce((total, entry) => total + entry.size, 0)
    },
    syncSnapshot,
    runShard,
  }
})

export type Coordinator = Effect.Success<ReturnType<typeof makeCoordinator>>
