import { Schema } from 'effect'
import { CommandResult, TestResult } from './contracts.ts'

export const FileEntry = Schema.Struct({ path: Schema.String, hash: Schema.String, size: Schema.Number })
export type FileEntry = typeof FileEntry.Type

export const WorkerCapabilities = Schema.Struct({
  cpus: Schema.Number,
  slots: Schema.Number,
  tools: Schema.Array(Schema.String),
  platform: Schema.String,
  /** Free-form `key` or `key=value` tags (`gpu`, `region=eu`); `fleet.run { labels }` places only on a worker carrying all of them. Absent on older workers. */
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * This worker understands `RunStream`/`Cancel` and streams `Output` frames (`fleet.exec`). Absent on a worker running a
   * maocode from before streamed commands; the coordinator refuses it with an upgrade hint instead of leaving it stuck.
   */
  streams: Schema.optionalKey(Schema.Boolean),
})
export type WorkerCapabilities = typeof WorkerCapabilities.Type

const Blob = Schema.Struct({ hash: Schema.String, content: Schema.Uint8ArrayFromBase64 })

/** One file a program changed: the content it left, or null when it deleted the path. */
export const ChangedFile = Schema.Struct({ path: Schema.String, content: Schema.NullOr(Schema.Uint8ArrayFromBase64) })
export type ChangedFile = typeof ChangedFile.Type

/** Frames a worker sends. One JSON string per WebSocket frame; blobs travel base64-inline. */
export const WorkerMessage = Schema.Union([
  Schema.TaggedStruct('Hello', {
    token: Schema.String,
    workerId: Schema.String,
    capabilities: WorkerCapabilities,
    cachedBlobs: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct('Heartbeat', {}),
  Schema.TaggedStruct('Need', { requestId: Schema.String, missing: Schema.Array(Schema.String) }),
  Schema.TaggedStruct('Ready', { requestId: Schema.String }),
  Schema.TaggedStruct('ShardDone', { requestId: Schema.String, results: Schema.Array(TestResult) }),
  Schema.TaggedStruct('CommandDone', { requestId: Schema.String, result: CommandResult }),
  /** One decoded text chunk of a `RunStream` program: stdout and stderr arrive interleaved as they are produced. */
  Schema.TaggedStruct('Output', { requestId: Schema.String, stream: Schema.Literals(['stdout', 'stderr']), text: Schema.String }),
  /** The program ended. `exitCode` is null when a signal killed it or the timeout fired (`timedOut`). */
  Schema.TaggedStruct('StreamDone', {
    requestId: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    timedOut: Schema.Boolean,
  }),
  Schema.TaggedStruct('Failed', { requestId: Schema.String, message: Schema.String }),
  /**
   * The files a `RunStream` program changed in its snapshot, sent once after it exits and before its `StreamDone`: what
   * `fleet.exec` applies to the caller's workspace. `content` is null for a path the program deleted.
   */
  Schema.TaggedStruct('Changed', { requestId: Schema.String, files: Schema.Array(ChangedFile), truncated: Schema.Boolean }),
])
export type WorkerMessage = typeof WorkerMessage.Type

/** Frames the coordinator sends. */
export const CoordinatorMessage = Schema.Union([
  Schema.TaggedStruct('Welcome', { heartbeatMs: Schema.Number }),
  Schema.TaggedStruct('Denied', { reason: Schema.String }),
  Schema.TaggedStruct('Prepare', { requestId: Schema.String, snapshotId: Schema.String, manifest: Schema.Array(FileEntry) }),
  Schema.TaggedStruct('Blobs', { requestId: Schema.String, snapshotId: Schema.String, blobs: Schema.Array(Blob) }),
  Schema.TaggedStruct('RunShard', { requestId: Schema.String, snapshotId: Schema.String, leaseId: Schema.String, files: Schema.Array(Schema.String) }),
  Schema.TaggedStruct('RunCommand', {
    requestId: Schema.String,
    snapshotId: Schema.String,
    command: Schema.String,
    cwd: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
  }),
  /** One program, no shell, inside a synced snapshot; its output comes back as `Output`/`StreamDone` frames. */
  Schema.TaggedStruct('RunStream', {
    requestId: Schema.String,
    snapshotId: Schema.String,
    binary: Schema.String,
    args: Schema.Array(Schema.String),
    /** `null` removes an inherited name; a value overrides it. The rest of the environment is inherited. */
    env: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
    stdin: Schema.NullOr(Schema.String),
    cwd: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
  }),
  /** Interrupts a `RunStream` request; closing its scope kills the process group. */
  Schema.TaggedStruct('Cancel', { requestId: Schema.String }),
  /** Asks the worker to delete a materialized snapshot once no shard runs in it; sent when a `tests.run` ends. */
  Schema.TaggedStruct('Release', { snapshotId: Schema.String }),
])
export type CoordinatorMessage = typeof CoordinatorMessage.Type

export const WorkerMessageJson = Schema.fromJsonString(WorkerMessage)
export const CoordinatorMessageJson = Schema.fromJsonString(CoordinatorMessage)
