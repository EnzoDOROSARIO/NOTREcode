import { CurrentInvocation, type Invocation } from '@maocode/kernel'
import { Effect, type FileSystem, Option } from 'effect'

/** What a read saw: a later write compares it with the file on disk to detect someone else's change. */
interface Receipt {
  readonly mtime: number | undefined
  readonly size: bigint
}

const ownerOf = (invocation: Invocation): string => invocation.scope.thread ?? `participant:${invocation.participant.id}`

const receiptOf = (info: FileSystem.File.Info): Receipt => ({ mtime: Option.getOrUndefined(info.mtime)?.getTime(), size: BigInt(info.size) })

/**
 * Read receipts per thread (or per participant outside a thread). A thread may overwrite a file only after reading
 * it, and only while it is unchanged since. Receipts live with the plugin generation: a reload forgets them, which
 * costs one re-read and never allows a blind write.
 */
export const makeReadLedger = () => {
  const owners = new Map<string, Map<string, Receipt>>()

  const record = (absolute: string, info: FileSystem.File.Info) =>
    Effect.map(Effect.service(CurrentInvocation), invocation => {
      const owner = ownerOf(invocation)
      const receipts = owners.get(owner) ?? new Map<string, Receipt>()
      receipts.set(absolute, receiptOf(info))
      owners.set(owner, receipts)
    })

  /** `undefined` when the write may proceed, otherwise why it may not. */
  const check = (absolute: string, info: FileSystem.File.Info) =>
    Effect.map(Effect.service(CurrentInvocation), (invocation): 'never-read' | 'changed-since-read' | undefined => {
      const receipt = owners.get(ownerOf(invocation))?.get(absolute)
      if (receipt === undefined) return 'never-read'
      const now = receiptOf(info)
      return receipt.mtime === now.mtime && receipt.size === now.size ? undefined : 'changed-since-read'
    })

  return { record, check }
}

export type ReadLedger = ReturnType<typeof makeReadLedger>
