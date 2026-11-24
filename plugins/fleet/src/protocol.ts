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
})
export type WorkerCapabilities = typeof WorkerCapabilities.Type

const Blob = Schema.Struct({ hash: Schema.String, content: Schema.Uint8ArrayFromBase64 })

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
  Schema.TaggedStruct('Failed', { requestId: Schema.String, message: Schema.String }),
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
])
export type CoordinatorMessage = typeof CoordinatorMessage.Type

export const WorkerMessageJson = Schema.fromJsonString(WorkerMessage)
export const CoordinatorMessageJson = Schema.fromJsonString(CoordinatorMessage)
