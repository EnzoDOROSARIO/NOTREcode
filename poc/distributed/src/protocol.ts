import { Schema } from 'effect'

export const FileEntry = Schema.Struct({ path: Schema.String, hash: Schema.String, size: Schema.Number })
export type FileEntry = typeof FileEntry.Type

export const TestResult = Schema.Struct({
  path: Schema.String,
  exitCode: Schema.Number,
  output: Schema.String,
  durationMs: Schema.Number,
  ranOn: Schema.String,
})
export type TestResult = typeof TestResult.Type

export const WorkerCapabilities = Schema.Struct({
  cpus: Schema.Number,
  slots: Schema.Number,
  tools: Schema.Array(Schema.String),
  platform: Schema.String,
})
export type WorkerCapabilities = typeof WorkerCapabilities.Type

const Blob = Schema.Struct({ hash: Schema.String, content: Schema.Uint8ArrayFromBase64 })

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
  Schema.TaggedStruct('Failed', { requestId: Schema.String, message: Schema.String }),
])
export type WorkerMessage = typeof WorkerMessage.Type

export const CoordinatorMessage = Schema.Union([
  Schema.TaggedStruct('Welcome', { heartbeatMs: Schema.Number }),
  Schema.TaggedStruct('Denied', { reason: Schema.String }),
  Schema.TaggedStruct('Prepare', { requestId: Schema.String, snapshotId: Schema.String, manifest: Schema.Array(FileEntry) }),
  Schema.TaggedStruct('Blobs', { requestId: Schema.String, snapshotId: Schema.String, blobs: Schema.Array(Blob) }),
  Schema.TaggedStruct('RunShard', { requestId: Schema.String, snapshotId: Schema.String, leaseId: Schema.String, files: Schema.Array(Schema.String) }),
])
export type CoordinatorMessage = typeof CoordinatorMessage.Type

export const WorkerMessageJson = Schema.fromJsonString(WorkerMessage)
export const CoordinatorMessageJson = Schema.fromJsonString(CoordinatorMessage)
