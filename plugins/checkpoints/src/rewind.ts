import { type InvokeError, Kernel } from '@maocode/kernel'
import { messagesList, ThreadNotFound, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { Effect, Option, Schema } from 'effect'
import { type BlobDeps, captureTree, restoreTree } from './blobs.ts'
import {
  type Checkpoint,
  type CheckpointDiffResult,
  CheckpointForkFailed,
  CheckpointForkUnavailable,
  CheckpointIoFailure,
  CheckpointNotFound,
  CheckpointNothingToRewind,
  CheckpointRepoFailed,
  CheckpointStorageFailure,
  CheckpointTreeTruncated,
  CheckpointWorkspaceUnavailable,
  type ConversationRewind,
  type FileChange,
  type FileRewind,
  RepoRewind,
  type RewindResult,
} from './contracts.ts'
import type { Git } from './git.ts'
import type { Jj } from './jj.ts'
import type { CheckpointStore } from './store.ts'

/** Every failure `checkpoints.diff` can produce. */
export type CheckpointDiffError =
  | CheckpointNotFound
  | CheckpointStorageFailure
  | CheckpointWorkspaceUnavailable
  | CheckpointRepoFailed
  | CheckpointIoFailure
  | ThreadNotFound
  | ThreadsStorageFailure
  | InvokeError

/** Every failure `checkpoints.rewind` can produce. */
export type CheckpointRewindError =
  | CheckpointDiffError
  | CheckpointNotFound
  | CheckpointNothingToRewind
  | CheckpointTreeTruncated
  | CheckpointForkUnavailable
  | CheckpointForkFailed

export interface RewinderDeps {
  readonly store: CheckpointStore
  readonly jj: Jj
  readonly git: Git
  readonly blobs: BlobDeps
  /** Operation id that forks a thread; `threads` contributes `threads.fork`. Resolved at runtime, so a plugin set without it fails with a hint. */
  readonly forkOperationId: string
}

export interface RewindInput {
  readonly checkpointId: string
  readonly files: boolean
  readonly conversation: boolean
}

const pageLimit = 500

/** Messages posted after the checkpoint's seq, in order, one page. */
const messagesAfter = (threadId: string, seq: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel.invoke(messagesList, { thread: threadId, cursor: seq, order: 'asc', limit: pageLimit })
  })

/** Existence check with the plugin's error type: a raw `PlatformError` never leaks out of a checkpoint operation. */
const fileExists = (deps: Pick<BlobDeps, 'fs'>, absolute: string) =>
  deps.fs
    .exists(absolute)
    .pipe(Effect.mapError(cause => new CheckpointIoFailure({ path: absolute, message: cause.message, hint: 'Check that the path is readable, then retry.' })))

const missingWorkspace = (threadId: string, checkpoint: Checkpoint) =>
  new CheckpointWorkspaceUnavailable({
    threadId,
    hint: `The directory ${checkpoint.workspacePath ?? '(none)'} recorded by this checkpoint is gone. Rewind the conversation instead, or recreate the workspace and forget the checkpoint.`,
  })

const truncatedCheckpoint = (checkpointId: string) =>
  new CheckpointTreeTruncated({
    checkpointId,
    hint: 'This checkpoint hit the snapshot limits, so rewinding it would delete files it never recorded. Raise the plugin limits (maxFiles/maxFileBytes/maxTotalBytes) and take a new checkpoint, or use a JJ workspace.',
  })

const changedFiles = (
  recorded: ReadonlyArray<{ readonly path: string; readonly hash: string }>,
  current: ReadonlyArray<{ readonly path: string; readonly hash: string }>,
): ReadonlyArray<FileChange> => {
  const previous = new Map(recorded.map(file => [file.path, file.hash]))
  const next = new Map(current.map(file => [file.path, file.hash]))
  const changes: Array<FileChange> = []
  for (const [path, hash] of next) {
    const before = previous.get(path)
    if (before === undefined) changes.push({ path, change: 'added' })
    else if (before !== hash) changes.push({ path, change: 'modified' })
  }
  for (const path of previous.keys()) if (!next.has(path)) changes.push({ path, change: 'removed' })
  return changes.sort((left, right) => left.path.localeCompare(right.path))
}

const forkOutput = Schema.Struct({ id: Schema.String })
const decodeForkOutput = Schema.decodeUnknownEffect(forkOutput)

const describeFailure = (error: { readonly _tag: string }) =>
  'message' in error && typeof error.message === 'string' ? `${error._tag}: ${error.message}` : error._tag

/**
 * Reads what changed since a checkpoint and rewinds a thread to one. Files are restored through JJ when the thread has
 * a workspace (the recorded commit id is exact) and through the blob store otherwise; the conversation half forks the
 * thread at the checkpoint's seq, so nothing is ever deleted from the source thread.
 */
export const makeRewinder = (deps: RewinderDeps) => {
  const diff = (checkpointId: string): Effect.Effect<CheckpointDiffResult, CheckpointDiffError, Kernel> =>
    Effect.gen(function* () {
      const checkpoint = yield* deps.store.get(checkpointId)
      const current: ReadonlyArray<FileChange> =
        checkpoint.kind === 'repos'
          ? yield* Effect.gen(function* () {
              const path = checkpoint.workspacePath
              if (path === null) return yield* missingWorkspace(checkpoint.threadId, checkpoint)
              const exists = yield* fileExists(deps.blobs, path)
              if (!exists) return yield* missingWorkspace(checkpoint.threadId, checkpoint)
              const prefixed = checkpoint.repos.length > 1
              const changes = yield* Effect.forEach(
                checkpoint.repos,
                repo =>
                  Effect.gen(function* () {
                    const commit = repo.commitId
                    if (commit === null)
                      return yield* new CheckpointStorageFailure({
                        message: `checkpoint ${checkpointId} records repository ${repo.name} without a commit id`,
                        hint: 'Take a new checkpoint; this row was written by an older or broken version.',
                      })
                    const changed = repo.vcs === 'git' ? yield* deps.git.diff(repo.workspacePath, commit) : yield* deps.jj.diff(repo.workspacePath, commit)
                    return changed.map(change => ({ ...change, path: prefixed ? `${repo.name}/${change.path}` : change.path }))
                  }),
                { concurrency: 1 },
              )
              return changes.flat().sort((left, right) => left.path.localeCompare(right.path))
            })
          : checkpoint.kind === 'blobs'
            ? yield* Effect.gen(function* () {
                const root = checkpoint.workspacePath
                if (root === null) return yield* missingWorkspace(checkpoint.threadId, checkpoint)
                const exists = yield* fileExists(deps.blobs, root)
                if (!exists) return yield* missingWorkspace(checkpoint.threadId, checkpoint)
                const tree = yield* captureTree(deps.blobs, root)
                const recorded = yield* deps.store.files(checkpointId)
                return changedFiles(
                  recorded,
                  tree.files.map(file => ({ path: file.path, hash: file.hash })),
                )
              })
            : yield* Effect.gen(function* () {
                const path = checkpoint.workspacePath
                const commit = checkpoint.jjCommitId
                if (path === null || commit === null)
                  return yield* new CheckpointStorageFailure({
                    message: `checkpoint ${checkpointId} is a JJ checkpoint without a workspace path or commit id`,
                    hint: 'Take a new checkpoint; this row was written by an older or broken version.',
                  })
                const exists = yield* fileExists(deps.blobs, path)
                if (!exists) return yield* missingWorkspace(checkpoint.threadId, checkpoint)
                return yield* deps.jj.diff(path, commit)
              })
      const page = yield* messagesAfter(checkpoint.threadId, checkpoint.messageSeq)
      return {
        checkpointId,
        threadId: checkpoint.threadId,
        messageSeq: checkpoint.messageSeq,
        files: current.slice(0, pageLimit),
        truncated: current.length > pageLimit,
        conversation: {
          newMessages: page.messages.length,
          latestSeq: page.messages.at(-1)?.seq ?? null,
          truncated: page.next !== null,
        },
      }
    })

  const rewind = (input: RewindInput): Effect.Effect<RewindResult, CheckpointRewindError, Kernel> =>
    Effect.gen(function* () {
      const checkpoint = yield* deps.store.get(input.checkpointId)
      if (!input.files && !input.conversation)
        return yield* new CheckpointNothingToRewind({
          checkpointId: input.checkpointId,
          hint: 'Set `files`, `conversation`, or both: a rewind of neither target does nothing.',
        })

      const files = input.files ? yield* rewindFiles(checkpoint) : null
      const conversation = input.conversation ? yield* rewindConversation(checkpoint) : null
      return { checkpointId: checkpoint.id, files, conversation }
    })

  const rewindFiles = (checkpoint: Checkpoint): Effect.Effect<FileRewind | null, CheckpointRewindError, Kernel> =>
    Effect.gen(function* () {
      const path = checkpoint.workspacePath
      if (path === null) return yield* missingWorkspace(checkpoint.threadId, checkpoint)
      const exists = yield* fileExists(deps.blobs, path)
      if (!exists) return yield* missingWorkspace(checkpoint.threadId, checkpoint)

      if (checkpoint.kind === 'repos') {
        if (checkpoint.repos.length === 0)
          return yield* new CheckpointStorageFailure({
            message: `checkpoint ${checkpoint.id} records no repository state`,
            hint: 'Take a new checkpoint; this row was written by an older or broken version.',
          })
        const rewound = yield* Effect.forEach(
          checkpoint.repos,
          repo =>
            Effect.gen(function* () {
              const commit = repo.commitId
              if (commit === null)
                return yield* new CheckpointStorageFailure({
                  message: `checkpoint ${checkpoint.id} records repository ${repo.name} without a commit id`,
                  hint: 'Take a new checkpoint; this row was written by an older or broken version.',
                })
              const stuck = (after: ReadonlyArray<FileChange>) =>
                new CheckpointRepoFailed({
                  command: `restore ${repo.name} to ${commit}`,
                  exitCode: 0,
                  stderr: after.map(entry => `${entry.change} ${entry.path}`).join('\n'),
                  hint: 'The repository left differences after the restore (a conflicted parent, or a concurrent edit in this worktree). Inspect it with `jj st` / `git status` and retry once it is quiet.',
                })
              if (repo.vcs === 'git') {
                const before = yield* deps.git.diff(repo.workspacePath, commit)
                yield* deps.git.restore(repo.workspacePath, commit)
                const after = yield* deps.git.diff(repo.workspacePath, commit)
                if (after.length > 0) return yield* stuck(after)
                return {
                  name: repo.name,
                  restored: before.filter(entry => entry.change !== 'added').length,
                  removed: before.filter(entry => entry.change === 'added').length,
                  conflicted: yield* deps.git.conflicted(repo.workspacePath),
                } satisfies typeof RepoRewind.Type
              }
              const before = yield* deps.jj.diff(repo.workspacePath, commit)
              yield* deps.jj.restore(repo.workspacePath, commit)
              const after = yield* deps.jj.diff(repo.workspacePath, commit)
              if (after.length > 0) return yield* stuck(after)
              return {
                name: repo.name,
                restored: before.filter(entry => entry.change !== 'added').length,
                removed: before.filter(entry => entry.change === 'added').length,
                conflicted: yield* deps.jj.conflicted(repo.workspacePath),
              } satisfies typeof RepoRewind.Type
            }),
          { concurrency: 1 },
        )
        return {
          threadId: checkpoint.threadId,
          kind: 'repos',
          workspacePath: path,
          restored: rewound.reduce((total, repo) => total + repo.restored, 0),
          removed: rewound.reduce((total, repo) => total + repo.removed, 0),
          conflicted: rewound.some(repo => repo.conflicted),
          repos: rewound,
        }
      }

      if (checkpoint.kind === 'jj') {
        const commit = checkpoint.jjCommitId
        if (commit === null)
          return yield* new CheckpointStorageFailure({
            message: `checkpoint ${checkpoint.id} is a JJ checkpoint without a commit id`,
            hint: 'Take a new checkpoint; this row was written by an older or broken version.',
          })
        const before = yield* deps.jj.diff(path, commit)
        yield* deps.jj.restore(path, commit)
        const after = yield* deps.jj.diff(path, commit)
        if (after.length > 0)
          return yield* new CheckpointRepoFailed({
            command: `jj diff --from ${commit} --to @ --summary`,
            exitCode: 0,
            stderr: after.map(entry => `${entry.change} ${entry.path}`).join('\n'),
            hint: 'JJ left differences after the restore (a conflicted parent, or a concurrent edit in this workspace). Inspect with `jj st` and retry once the workspace is quiet.',
          })
        return {
          threadId: checkpoint.threadId,
          kind: 'jj',
          workspacePath: path,
          restored: before.filter(entry => entry.change !== 'added').length,
          removed: before.filter(entry => entry.change === 'added').length,
          conflicted: yield* deps.jj.conflicted(path),
          repos: [],
        }
      }

      if (checkpoint.truncated) return yield* truncatedCheckpoint(checkpoint.id)
      const recorded = yield* deps.store.files(checkpoint.id)
      const restored = yield* restoreTree(deps.blobs, {
        root: path,
        recorded: recorded.map(file => ({ path: file.path, hash: file.hash })),
        readBlob: hash => deps.store.blob(hash),
      })
      return {
        threadId: checkpoint.threadId,
        kind: 'blobs',
        workspacePath: path,
        restored: restored.restored,
        removed: restored.removed,
        conflicted: false,
        repos: [],
      }
    })

  const rewindConversation = (checkpoint: Checkpoint): Effect.Effect<ConversationRewind, CheckpointRewindError, Kernel> =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const operation = yield* Effect.option(kernel.operation(deps.forkOperationId))
      if (Option.isNone(operation))
        return yield* new CheckpointForkUnavailable({
          threadId: checkpoint.threadId,
          hint: `No plugin contributes \`${deps.forkOperationId}\`. Load @maocode/threads (it defines the fork), or rewind \`files\` only.`,
        })
      const output = yield* kernel.invokeEncoded(deps.forkOperationId, { threadId: checkpoint.threadId, atSeq: checkpoint.messageSeq }).pipe(
        Effect.mapError(
          cause =>
            new CheckpointForkFailed({
              threadId: checkpoint.threadId,
              message: describeFailure(cause),
              hint: `Check that \`${deps.forkOperationId}\` exists in the loaded threads plugin and that the thread still exists, then retry.`,
            }),
        ),
      )
      const forked = yield* decodeForkOutput(output).pipe(
        Effect.mapError(
          () =>
            new CheckpointForkFailed({
              threadId: checkpoint.threadId,
              message: `\`${deps.forkOperationId}\` returned a value without a string \`id\``,
              hint: 'Load a @maocode/threads version whose `threads.fork` returns the new thread (with its `id`).',
            }),
        ),
      )
      return { sourceThreadId: checkpoint.threadId, threadId: forked.id, messageSeq: checkpoint.messageSeq }
    })

  return { diff, rewind }
}

export type Rewinder = ReturnType<typeof makeRewinder>
