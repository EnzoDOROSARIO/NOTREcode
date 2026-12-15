import { contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import { invoke } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Option, Path } from 'effect'
import { workspaceRoot } from './contracts.ts'
import { contentHash, type ReadLedger, type ReadReceipt } from './read-ledger.ts'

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

const source = '@notrecode/tools-core'
/** The one key `agent.context.inject` this plugin answers to: the agent loop owns the contract. */
const injectionOperationId = 'agent.context.inject'

const stamp = (time: number | undefined): string => (time === undefined ? 'an unknown time' : new Date(time).toISOString())

/**
 * Turns the read receipts the ledger already keeps into `file-changed` injections on demand: a receipt the thread wrote
 * itself is refreshed by that write, so its own edits stay quiet. No watcher and no timer: the work happens when the
 * loop asks for this step's context.
 */
export const makeFileChanged = Effect.fn('file changed make')(function* (options: ResolvedFileChanged, ledger: ReadLedger) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  /** Absolute paths are what the ledger holds; the model gets the path as the tools show it. */
  const relativeTo = (root: string, absolute: string) => path.relative(root, absolute).split(path.sep).join('/')

  const compared = (root: string, absolute: string, receipt: ReadReceipt): Effect.Effect<Change | undefined> =>
    Effect.gen(function* () {
      const key = relativeTo(root, absolute)
      const info = yield* Effect.option(fs.stat(absolute))

      if (Option.isNone(info)) return { key, text: `was removed or moved since you read it at ${stamp(receipt.readAt)}.` }
      const bytes = yield* fs.readFile(absolute).pipe(Effect.option)
      if (Option.isNone(bytes)) return { key, text: `was removed or moved since you read it at ${stamp(receipt.readAt)}.` }
      const version = ledger.versionOf(info.value, yield* contentHash(bytes.value))
      if (ledger.sameVersion(receipt, version)) return undefined

      return {
        key,
        text: `changed since you read it at ${stamp(receipt.readAt)}: it was last written at ${stamp(version.mtime)}. Read it again before relying on what it said, or fs.write and fs.edit refuse it.`,
      }
    })

  const entries = (threadId: string) =>
    Effect.gen(function* () {
      const receipts = yield* ledger.snapshot(threadId)
      if (receipts.length === 0) return []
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

  return { contributions }
})
