import { type InvokeError, Kernel } from '@maocode/kernel'
import { messagesList, ThreadNotFound, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { workspacesGet } from '@maocode/workspace-jj/contracts'
import { Effect, Option } from 'effect'
import { type BlobDeps, captureTree } from './blobs.ts'
import { type Checkpoint, CheckpointIoFailure, type CheckpointRepoFailed, type CheckpointStorageFailure, CheckpointWorkspaceUnavailable } from './contracts.ts'
import type { Jj } from './jj.ts'
import type { CheckpointStore, StoredBlob, StoredFile } from './store.ts'

/** Every failure a capture can produce, in the order the operations declare them. */
export type CheckpointCaptureError =
  | CheckpointWorkspaceUnavailable
  | CheckpointRepoFailed
  | CheckpointIoFailure
  | CheckpointStorageFailure
  | ThreadNotFound
  | ThreadsStorageFailure
  | InvokeError

export interface RecorderDeps {
  readonly store: CheckpointStore
  readonly jj: Jj
  readonly blobs: BlobDeps
}

export interface RecordInput {
  readonly threadId: string
  readonly label: string | undefined
}

/** Existence check with the plugin's error type: a raw `PlatformError` never leaks out of a checkpoint operation. */
const fileExists = (deps: Pick<BlobDeps, 'fs'>, absolute: string) =>
  deps.fs
    .exists(absolute)
    .pipe(Effect.mapError(cause => new CheckpointIoFailure({ path: absolute, message: cause.message, hint: 'Check that the path is readable, then retry.' })))

const missingWorkspace = (threadId: string) =>
  new CheckpointWorkspaceUnavailable({
    threadId,
    hint: 'The thread workspace directory is gone. Recreate it with `workspaces.create` or forget it with `workspaces.remove { force: true }`, then retry.',
  })

const noRoot = (threadId: string) =>
  new CheckpointWorkspaceUnavailable({
    threadId,
    hint: 'Load @maocode/workspace-jj (per-thread JJ workspaces) or @maocode/tools-core (workspace.root) so a checkpoint has a directory to cover.',
  })

/** Content-addressed blob rows for one capture: a hash twice (same content in two files) stores once. */
const blobsOf = (files: ReadonlyArray<{ readonly hash: string; readonly bytes: Uint8Array }>): ReadonlyArray<StoredBlob> => {
  const byHash = new Map<string, Uint8Array>()
  for (const file of files) if (!byHash.has(file.hash)) byHash.set(file.hash, file.bytes)
  return [...byHash].map(([hash, bytes]) => ({ hash, bytes }))
}

/**
 * Records a checkpoint: the thread's newest message seq plus the state of the directory the thread works in. A thread
 * with a JJ workspace records JJ metadata only (JJ keeps the content); otherwise a bounded, content-addressed snapshot
 * of every file is stored, which a later rewind can write back.
 */
export const makeRecorder = (deps: RecorderDeps) => {
  /** Records unconditionally; a manual save point is never deduplicated. */
  const record = (input: RecordInput): Effect.Effect<Checkpoint, CheckpointCaptureError, Kernel> =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      // Newest message first: `messageSeq` is what the turn is about to answer, and where a rewind forks.
      const page = yield* kernel.invoke(messagesList, { thread: input.threadId, order: 'desc', limit: 1 })
      const messageSeq = page.messages[0]?.seq ?? 0
      const createdAt = Date.now()
      const base = { id: crypto.randomUUID(), threadId: input.threadId, messageSeq, label: input.label ?? null, createdAt } as const
      const workspace = yield* Effect.option(kernel.invoke(workspacesGet, { thread: input.threadId }))

      if (Option.isSome(workspace)) {
        const path = workspace.value.path
        const exists = yield* fileExists(deps.blobs, path)
        if (!exists) return yield* missingWorkspace(input.threadId)
        const state = yield* deps.jj.state(path)
        const checkpoint: Checkpoint = {
          ...base,
          kind: 'jj',
          project: workspace.value.project,
          workspacePath: path,
          jjOperationId: state.operationId,
          jjChangeId: state.changeId,
          jjCommitId: state.commitId,
          fileCount: 0,
          byteCount: 0,
          truncated: false,
        }
        yield* deps.store.insert({ checkpoint, files: [], blobs: [] })
        return checkpoint
      }

      const root = yield* Effect.option(kernel.invoke(workspaceRoot, {}))
      if (Option.isNone(root)) return yield* noRoot(input.threadId)
      const tree = yield* captureTree(deps.blobs, root.value.root)
      const checkpoint: Checkpoint = {
        ...base,
        kind: 'blobs',
        project: null,
        workspacePath: root.value.root,
        jjOperationId: null,
        jjChangeId: null,
        jjCommitId: null,
        fileCount: tree.files.length,
        byteCount: tree.byteCount,
        truncated: tree.truncated,
      }
      const files: ReadonlyArray<StoredFile> = tree.files.map(file => ({ path: file.path, hash: file.hash, size: file.size }))
      yield* deps.store.insert({ checkpoint, files, blobs: blobsOf(tree.files) })
      return checkpoint
    })

  /** A turn's checkpoint: skipped when the thread already has one at its newest seq (a resumed turn adds nothing). */
  const recordAtTurnStart = (threadId: string): Effect.Effect<Option.Option<Checkpoint>, CheckpointCaptureError, Kernel> =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const page = yield* kernel.invoke(messagesList, { thread: threadId, order: 'desc', limit: 1 })
      const messageSeq = page.messages[0]?.seq ?? 0
      if (yield* deps.store.has(threadId, messageSeq)) return Option.none()
      return Option.some(yield* record({ threadId, label: undefined }))
    })

  return { record, recordAtTurnStart }
}

export type Recorder = ReturnType<typeof makeRecorder>
