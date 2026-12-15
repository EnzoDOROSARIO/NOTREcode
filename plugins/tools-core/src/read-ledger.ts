import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { Clock, Effect, type FileSystem, Option } from 'effect'
import { Digest } from 'effect/crypto'

/** What a file said on disk: a later stat compares it with this to detect someone else's change. */
interface Version {
  readonly mtime: number | undefined
  readonly size: bigint
  readonly sha256: string
}

/** What a read saw: a version, and when the thread read it if anyone asks. */
export interface ReadReceipt extends Version {
  /** Set only when the ledger keeps read times (`fileChanged.enabled`); otherwise absent, and no clock is read. */
  readonly readAt?: number
}

const ownerOf = (invocation: Invocation): string => invocation.scope.thread ?? `participant:${invocation.participant.id}`

/**
 * Where receipts outlive this process: the installation's SQLite, so an approval resumed by another process (the CLI is
 * one process per command) still knows what the thread read. Absent where a kernel has no store (a browser page, a bare
 * kernel in a unit test), and the ledger then keeps the receipts of this process only.
 */
export interface ReadReceiptStore {
  readonly record: (owner: string, absolute: string, receipt: ReadReceipt) => Effect.Effect<void>
  readonly receipt: (owner: string, absolute: string) => Effect.Effect<ReadReceipt | undefined>
  readonly all: (owner: string) => Effect.Effect<ReadonlyArray<readonly [string, ReadReceipt]>>
}

/** The content hash a write checks: same size and mtime still differ when the bytes changed. */
export const contentHash = (bytes: Uint8Array): Effect.Effect<string> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, bytes)
  }).pipe(Effect.provide(Digest.layerWebCrypto))

/** The one place a stat becomes a receipt's metadata, so the guard and the reminder never disagree. */
const versionOf = (info: FileSystem.File.Info, sha256: string): Version => ({
  mtime: Option.getOrUndefined(info.mtime)?.getTime(),
  size: BigInt(info.size),
  sha256,
})

/** Both compare `mtime`, `size` and content hash: a receipt is current while the file on disk is the version it saw. */
const sameVersion = (left: Version, right: Version): boolean => left.mtime === right.mtime && left.size === right.size && left.sha256 === right.sha256

/**
 * Read receipts per thread (or per participant outside a thread). A thread may overwrite a file only after reading
 * it, and only while it is unchanged since. This process's receipts live in memory; with a store they also survive it,
 * so a turn resumed by another process (or after a keeper restart) still knows what the thread read. Missing both, a
 * write is refused (`never-read`) rather than allowed blind.
 *
 * `readAt` keeps the time of each receipt in the same record, from the same `File.Info`: enabling file-changed must
 * not add a second write, a second `stat` or a second store to agree with this one.
 */
export const makeReadLedger = (options: { readonly readAt?: boolean; readonly store?: ReadReceiptStore } = {}) => {
  const owners = new Map<string, Map<string, ReadReceipt>>()
  const store = options.store

  const record = (absolute: string, info: FileSystem.File.Info, sha256: string) =>
    Effect.gen(function* () {
      const owner = ownerOf(yield* CurrentInvocation)
      const version = versionOf(info, sha256)
      const receipt: ReadReceipt = options.readAt === true ? { ...version, readAt: yield* Clock.currentTimeMillis } : version
      const receipts = owners.get(owner) ?? new Map<string, ReadReceipt>()
      receipts.set(absolute, receipt)
      owners.set(owner, receipts)
      // Written through, not batched: the next process to resume this thread asks on its own first edit.
      if (store !== undefined) yield* store.record(owner, absolute, receipt)
    })

  /** `undefined` when the write may proceed, otherwise why it may not. */
  const check = (absolute: string, info: FileSystem.File.Info, sha256: string) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      const owner = ownerOf(invocation)
      const current = versionOf(info, sha256)
      const kept = owners.get(owner)?.get(absolute)
      if (kept !== undefined && sameVersion(kept, current)) return undefined
      // A stale receipt here may be newer in the store: another process resumed this thread and wrote the file since.
      const stored = store === undefined ? undefined : yield* store.receipt(owner, absolute)

      const receipt = stored ?? kept
      if (receipt === undefined) return 'never-read' as const
      return sameVersion(receipt, current) ? undefined : ('changed-since-read' as const)
    })

  /**
   * One owner's receipts as a copy, so the caller reads them and cannot reach into the ledger: dropping a key here
   * would silently allow a blind write next time. Every receipt is written through, so a stored row is the newest any
   * process recorded and wins over the one this process kept, which another process may have outdated since; this
   * process's receipts fill in only where the store has no row (or there is no store).
   */
  const snapshot = (owner: string) =>
    Effect.gen(function* () {
      const merged = new Map<string, ReadReceipt>(owners.get(owner) ?? [])
      for (const [absolute, receipt] of store === undefined ? [] : yield* store.all(owner)) merged.set(absolute, receipt)

      return Array.from(merged)
    })

  // `versionOf` and `sameVersion` are the ledger's own idea of a version: the reminder compares through them, so the
  // guard and the reminder can never disagree about what counts as a change.
  return { record, check, snapshot, versionOf, sameVersion }
}

export type ReadLedger = ReturnType<typeof makeReadLedger>
