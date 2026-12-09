/**
 * The receipt a person sees before anything is removed. Pure: it reads the last walk and the liveness facts, and answers
 * what would die, what would stay shared, what is skipped and why, and the number the person will be held to.
 */

import type { DiskReceipt, DiskReceiptItem, DiskSkipped, DiskStore, DiskThreadState, ReclaimKind } from './contracts.ts'
import { reclaimableBytes, type DiskLink, type DiskRootUsage } from './walk.ts'

export interface PreviewThread {
  readonly thread: string
  readonly title: string
  readonly rootId: string
  readonly path: string
  readonly state: DiskThreadState
  readonly lastWriteAt: number | null
  readonly sizeBytes: number
  readonly uniqueBytes: number
  readonly runningProcess: string | null
}

export interface PreviewInput {
  readonly kind: ReclaimKind
  readonly ids: ReadonlyArray<string>
  readonly roots: ReadonlyArray<DiskRootUsage>
  readonly links: ReadonlyArray<DiskLink>
  readonly threads: ReadonlyArray<PreviewThread>
  readonly stores: ReadonlyArray<DiskStore>
  readonly now: number
  readonly scannedAt: number | null
  readonly staleAfterMs: number
  readonly liveWriteMs: number
}

const liveReason = (thread: PreviewThread, liveWriteMs: number): { reason: DiskSkipped['reason']; detail: string; action: string } | null => {
  if (thread.state === 'running')
    return {
      reason: 'running',
      detail: thread.runningProcess === null ? 'a turn is using this workspace' : `${thread.runningProcess} is running in this workspace`,
      action: 'reclaim once that turn ends',
    }
  if (thread.lastWriteAt !== null && Date.now() - thread.lastWriteAt < liveWriteMs) {
    const minutes = Math.max(1, Math.round((Date.now() - thread.lastWriteAt) / 60_000))
    return { reason: 'recent-write', detail: `written ${minutes} minute${minutes === 1 ? '' : 's'} ago`, action: 'reclaim when it has been idle for a while' }
  }
  if (thread.state === 'unknown')
    return { reason: 'unknown-owner', detail: 'nobody could tell whether a session is using it', action: 'reclaim after the next scan, when it is known' }
  return null
}

export const previewReclaim = (input: PreviewInput): DiskReceipt => {
  const scanned = new Map(input.roots.map(usage => [usage.root.id, usage]))
  const threadsById = new Map(input.threads.map(thread => [thread.thread, thread]))
  const storesById = new Map(input.stores.map(store => [store.id, store]))
  const stale = input.scannedAt === null || Date.now() - input.scannedAt > input.staleAfterMs

  if (input.kind === 'store-prune') {
    const items: Array<DiskReceiptItem> = []
    const skipped: Array<DiskSkipped> = []
    for (const id of input.ids) {
      const store = storesById.get(id)
      if (store === undefined) {
        skipped.push({ id, label: id, reason: 'not-found', detail: 'no shared store has this id', action: null })
        continue
      }
      const bytes = store.reclaimableBytes ?? 0
      items.push({
        id: store.id,
        label: store.label,
        kind: 'store-prune',
        path: store.path,
        sizeBytes: store.sizeBytes,
        uniqueBytes: bytes,
        setBytes: bytes,
        rebuild: 'a later install downloads the removed packages again',
        permanent: true,
      })
    }
    const setBytes = items.reduce((sum, item) => sum + item.setBytes, 0)
    return {
      kind: input.kind,
      items,
      skipped,
      uniqueBytes: setBytes,
      setBytes,
      staysSharedBytes: Math.max(0, items.reduce((sum, item) => sum + item.sizeBytes, 0) - setBytes),
      expectedFreeBytes: setBytes,
      permanent: true,
      scannedAt: input.scannedAt,
      stale,
    }
  }

  const items: Array<DiskReceiptItem> = []
  const skipped: Array<DiskSkipped> = []
  const selectedRoots = new Set<string>()
  for (const id of input.ids) {
    const thread = threadsById.get(id)
    if (thread === undefined) {
      skipped.push({ id, label: id, reason: 'not-found', detail: 'no thread workspace has this id', action: null })
      continue
    }
    const usage = scanned.get(thread.rootId)
    if (usage === undefined) {
      skipped.push({ id, label: thread.title, reason: 'not-found', detail: 'the workspace was not part of the last walk', action: 'rescan' })
      continue
    }
    const live = liveReason(thread, input.liveWriteMs)
    if (live !== null) {
      skipped.push({ id, label: thread.title, reason: live.reason, detail: live.detail, action: live.action })
      continue
    }
    selectedRoots.add(thread.rootId)
    items.push({
      id: thread.thread,
      label: thread.title,
      kind: 'thread-workspace',
      path: thread.path,
      sizeBytes: usage.sizeBytes,
      uniqueBytes: usage.uniqueBytes,
      setBytes: usage.uniqueBytes,
      rebuild: null,
      permanent: true,
    })
  }

  const setBytes = reclaimableBytes({ roots: input.roots, links: input.links }, selectedRoots)
  return {
    kind: input.kind,
    items,
    skipped,
    uniqueBytes: items.reduce((sum, item) => sum + item.uniqueBytes, 0),
    setBytes,
    staysSharedBytes: Math.max(0, items.reduce((sum, item) => sum + item.sizeBytes, 0) - setBytes),
    expectedFreeBytes: setBytes,
    permanent: true,
    scannedAt: input.scannedAt,
    stale,
  }
}
