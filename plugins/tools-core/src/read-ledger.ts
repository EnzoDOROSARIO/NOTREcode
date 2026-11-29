import { CurrentInvocation, type Invocation } from '@maocode/kernel'
import { Clock, Effect, type FileSystem, Option } from 'effect'

/** What a file said on disk: a later stat compares it with this to detect someone else's change. */
interface Version {
  readonly mtime: number | undefined
  readonly size: bigint
}

/** What a read saw: a version, and when the thread read it if anyone asks. */
export interface ReadReceipt extends Version {
  /** Set only when the ledger keeps read times (`fileChanged.enabled`); otherwise absent, and no clock is read. */
  readonly readAt?: number
}

const ownerOf = (invocation: Invocation): string => invocation.scope.thread ?? `participant:${invocation.participant.id}`

/** The one place a stat becomes a receipt's metadata, so the guard and the reminder never disagree. */
const versionOf = (info: FileSystem.File.Info): Version => ({
  mtime: Option.getOrUndefined(info.mtime)?.getTime(),
  size: BigInt(info.size),
})

/** Both compare `mtime` and `size`: a receipt is current while the file on disk is the version it saw. */
const sameVersion = (left: Version, right: Version): boolean => left.mtime === right.mtime && left.size === right.size

/**
 * Read receipts per thread (or per participant outside a thread). A thread may overwrite a file only after reading
 * it, and only while it is unchanged since. Receipts live with the plugin generation: a reload forgets them, which
 * costs one re-read and never allows a blind write.
 *
 * `readAt` keeps the time of each receipt in the same record, from the same `File.Info`: enabling file-changed must
 * not add a second write, a second `stat` or a second store to agree with this one.
 */
export const makeReadLedger = (options: { readonly readAt?: boolean } = {}) => {
  const owners = new Map<string, Map<string, ReadReceipt>>()

  const record = (absolute: string, info: FileSystem.File.Info) =>
    Effect.gen(function* () {
      const owner = ownerOf(yield* CurrentInvocation)
      const version = versionOf(info)
      const receipt: ReadReceipt = options.readAt === true ? { ...version, readAt: yield* Clock.currentTimeMillis } : version
      const receipts = owners.get(owner) ?? new Map<string, ReadReceipt>()
      receipts.set(absolute, receipt)
      owners.set(owner, receipts)
    })

  /** `undefined` when the write may proceed, otherwise why it may not. */
  const check = (absolute: string, info: FileSystem.File.Info) =>
    Effect.map(Effect.service(CurrentInvocation), (invocation): 'never-read' | 'changed-since-read' | undefined => {
      const receipt = owners.get(ownerOf(invocation))?.get(absolute)
      if (receipt === undefined) return 'never-read'
      return sameVersion(receipt, versionOf(info)) ? undefined : 'changed-since-read'
    })

  /**
   * One owner's receipts as a copy, so the caller reads them and cannot reach into the ledger: dropping a key here
   * would silently allow a blind write next time.
   */
  const snapshot = (owner: string): ReadonlyArray<readonly [string, ReadReceipt]> => {
    const receipts = owners.get(owner)
    return receipts === undefined ? [] : Array.from(receipts)
  }

  // `versionOf` and `sameVersion` are the ledger's own idea of a version: the reminder compares through them, so the
  // guard and the reminder can never disagree about what counts as a change.
  return { record, check, snapshot, versionOf, sameVersion }
}

export type ReadLedger = ReturnType<typeof makeReadLedger>
