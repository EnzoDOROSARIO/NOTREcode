/**
 * The receipt a person sees before a shared store is pruned. Pure: it reads the last walk's store rows and answers what
 * the store's own prune would free and what it would cost to get back.
 *
 * Workspaces are not here on purpose: destroying a thread workspace belongs to the Leftovers panel (one eligibility
 * rule for every path, one place that can rescue work), which links here for the bytes and asks `disk.liveness` before
 * it offers a verb. Storage keeps measurement, stores and the receipt for a store's own prune.
 */

import type { DiskReceipt, DiskStore } from './contracts.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

export interface PreviewInput {
  readonly ids: ReadonlyArray<string>
  readonly stores: ReadonlyArray<DiskStore>
  readonly scannedAt: number | null
  readonly staleAfterMs: number
}

export const previewPrune = (input: PreviewInput): DiskReceipt => {
  const storesById = new Map(input.stores.map(store => [store.id, store]))
  const stale = input.scannedAt === null || WallClock.currentTimeMillis() - input.scannedAt > input.staleAfterMs
  const items = input.ids.flatMap(id => {
    const store = storesById.get(id)
    if (store === undefined) return []
    const bytes = store.reclaimableBytes ?? 0
    return [
      {
        id: store.id,
        label: store.label,
        kind: 'store-prune' as const,
        path: store.path,
        sizeBytes: store.sizeBytes,
        uniqueBytes: bytes,
        setBytes: bytes,
        rebuild: 'a later install downloads the removed packages again',
        permanent: true,
      },
    ]
  })
  const skipped = input.ids
    .filter(id => !storesById.has(id))
    .map(id => ({ id, label: id, reason: 'not-found' as const, detail: 'no shared store has this id', action: null }))
  const setBytes = items.reduce((sum, item) => sum + item.setBytes, 0)
  return {
    kind: 'store-prune',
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
