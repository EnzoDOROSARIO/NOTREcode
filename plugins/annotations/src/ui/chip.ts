import { Component } from '@effect/ui'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { CallDrafts, makeDraftsView, RestoreDrafts } from './drafts-view.ts'

/**
 * "3 annotations ×" in the composer's attachment row (`thread.composer.attachments`, DSH's chip, r10-img1): the drafts
 * the next message carries. Pressing it opens their list above the composer; × deletes them all.
 */
export const AnnotationsChipNoDeps = makeDraftsView({ name: 'AnnotationsChip', frame: 'chip' })

export const AnnotationsChip = AnnotationsChipNoDeps.pipe(Component.provide([CallDrafts.layer, RestoreDrafts.layer]))

export default { component: AnnotationsChip, events: IslandEvents } satisfies IslandModule
