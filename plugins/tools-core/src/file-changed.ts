import { contributeEach, CurrentInvocation, type EachContribution, invoke } from '@maocode/kernel'
import { Clock, Effect, FileSystem, Option, Path } from 'effect'
import { workspaceRoot } from './contracts.ts'
import type { ReadLedger } from './read-ledger.ts'

/**
 * `plugins.builtin.tools.config.fileChanged`: tell the model at its next step which files it read have changed on disk
 * since, because someone else (the user, an editor, a build, another agent) wrote them. Off by default: it costs one
 * `stat` per file the thread read, once per step, and it only pays where the workspace moves under the agent.
 */
export interface FileChangedOptions {
  /** Report changed files as a `file-changed` context injection. Default false: no `stat`, no contribution. */
  readonly enabled?: boolean
  /** Changed paths one step names at most; the rest are counted in one line. Default 10. */
  readonly maxEntries?: number
}

/** `FileChangedOptions` with its defaults resolved, which is what the tracker reads. */
export interface ResolvedFileChanged {
  readonly enabled: boolean
  readonly maxEntries: number
}

export const resolveFileChanged = (options: FileChangedOptions | undefined): ResolvedFileChanged => ({
  enabled: options?.enabled ?? false,
  maxEntries: Math.max(1, options?.maxEntries ?? 10),
})

/** What a read saw: the thread read this version at `readAt`, and the file said this on disk. */
interface Receipt {
  readonly readAt: number
  readonly mtime: number | undefined
  readonly size: bigint
}

/** One path the next step should hear about, in the shape `agent.context.inject` carries. */
export interface FileChangedEntry {
  readonly kind: 'file-changed'
  readonly key: string
  readonly text: string
  readonly source: string
}

/** A changed path before it takes the injection's kind and source. */
interface Change {
  readonly key: string
  readonly text: string
}

const source = '@maocode/tools-core'
/** The one key `agent.context.inject` this plugin answers to: the agent loop owns the contract. */
const injectionOperationId = 'agent.context.inject'

const ownerOf = (invocation: { readonly scope: { readonly thread?: string | undefined }; readonly participant: { readonly id: string } }): string =>
  invocation.scope.thread ?? `participant:${invocation.participant.id}`

const stamp = (time: number | undefined): string => (time === undefined ? 'an unknown time' : new Date(time).toISOString())

/**
 * Remembers which files the calling thread read and when, from the read receipts the ledger already records, and turns
 * those the thread did not write itself into `file-changed` injections on demand. No watcher and no timer: the work
 * happens when the loop asks for this step's context.
 */
export const makeFileChanged = (options: ResolvedFileChanged) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    /** Per owner (thread, or participant outside one), the version each path was read at. */
    const owners = new Map<string, Map<string, Receipt>>()

    const remember = (absolute: string, info: FileSystem.File.Info) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const readAt = yield* Clock.currentTimeMillis
        const owner = ownerOf(invocation)
        const receipts = owners.get(owner) ?? new Map<string, Receipt>()
        receipts.set(absolute, { readAt, mtime: Option.getOrUndefined(info.mtime)?.getTime(), size: BigInt(info.size) })
        owners.set(owner, receipts)
      })

    /** The ledger, with a note of the version each read saw: a write records too, so the thread's own edits stay quiet. */
    const tracking = (inner: ReadLedger): ReadLedger => ({
      ...inner,
      record: (absolute, info) => Effect.andThen(inner.record(absolute, info), remember(absolute, info)),
    })

    /** Absolute paths are what the ledger holds; the model gets the path as the tools show it. */
    const relativeTo = (root: string, absolute: string) => path.relative(root, absolute).split(path.sep).join('/')

    const compared = (root: string, absolute: string, receipt: Receipt): Effect.Effect<Change | undefined> =>
      Effect.gen(function* () {
        const key = relativeTo(root, absolute)
        const info = yield* Effect.option(fs.stat(absolute))
        if (Option.isNone(info)) return { key, text: `was removed or moved since you read it at ${stamp(receipt.readAt)}.` }
        const mtime = Option.getOrUndefined(info.value.mtime)?.getTime()
        const size = BigInt(info.value.size)
        if (mtime === receipt.mtime && size === receipt.size) return undefined
        return {
          key,
          text: `changed since you read it at ${stamp(receipt.readAt)}: it was last written at ${stamp(mtime)}. Read it again before relying on what it said, or fs.write and fs.edit refuse it.`,
        }
      })

    const entries = (threadId: string) =>
      Effect.gen(function* () {
        const receipts = owners.get(threadId)
        if (receipts === undefined || receipts.size === 0) return []
        const { root } = yield* invoke(workspaceRoot, {})
        const found = yield* Effect.forEach(receipts, ([absolute, receipt]) => compared(root, absolute, receipt), {
          concurrency: 'unbounded',
        })
        const changed = found.filter(entry => entry !== undefined).sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
        const kept = changed.slice(0, options.maxEntries).map(entry => ({ kind: 'file-changed' as const, source, ...entry }))
        const rest = changed.length - kept.length
        if (rest === 0) return kept
        return [
          ...kept,
          {
            kind: 'file-changed' as const,
            key: 'more',
            source,
            text: `${rest} more files changed on disk since you read them; name one with fs.read to see what it says now.`,
          },
        ]
      })

    const contributions: ReadonlyArray<EachContribution> = [
      // The agent loop is another plugin: this selects its seam by id, so tools-core loads without it (no cycle).
      contributeEach({
        select: operation => operation.id === injectionOperationId,
        build: () => ({
          phase: 'finalize',
          name: 'file-changed',
          map: (collected: ReadonlyArray<FileChangedEntry>, input: { readonly threadId: string }) =>
            Effect.map(entries(input.threadId), found => [...collected, ...found]),
        }),
      }),
    ]

    return { tracking, contributions }
  })
