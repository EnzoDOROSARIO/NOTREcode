import type { BadgeCount } from '@maocode/docklayout/ui/view'
import type { PanelBadge } from '@maocode/runtime-contracts/ui'
import { Effect, Stream } from 'effect'

/**
 * The counts panel kinds draw on their rail item, tab and launcher row (`PanelKind.badge`). The count logic is the
 * plugin's (its query); the page only reads the number it names (`panel-badge-counts.ts`).
 */

/** A kind and the badge it declares. */
interface BadgeSource {
  readonly kind: string
  readonly badge: PanelBadge
}

/** The kinds that declare a badge, in registry order. */
const sourcesOf = (kinds: ReadonlyArray<{ readonly id: string; readonly badge?: PanelBadge | undefined }>): ReadonlyArray<BadgeSource> =>
  kinds.flatMap(kind => (kind.badge === undefined ? [] : [{ kind: kind.id, badge: kind.badge }]))

/** Every badge's count, merged: the reading loads with the first count, so a page with no badge never fetches it. */
const counts = (sources: ReadonlyArray<BadgeSource>) =>
  Stream.unwrap(Effect.promise(() => import('./panel-badge-counts.ts')).pipe(Effect.map(module => module.badgeCounts(sources))))

/** A kind's pill as the layout draws it: its count and tone, nothing at 0 or before the first read. */
const badgeOf = (options: {
  readonly counts: Readonly<Record<string, number>>
  readonly kind: { readonly id: string; readonly badge?: PanelBadge | undefined } | undefined
}): BadgeCount | undefined => {
  const count = options.kind === undefined ? 0 : (options.counts[options.kind.id] ?? 0)
  if (options.kind?.badge === undefined || count <= 0) return undefined
  return { count, tone: options.kind.badge.tone ?? 'accent' }
}

export class PanelBadgeCounts {
  static readonly sourcesOf = sourcesOf
  static readonly counts = counts
  static readonly badgeOf = badgeOf
}
