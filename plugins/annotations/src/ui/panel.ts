import { Component } from '@effect/ui'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { CallDrafts, makeDraftsView, RestoreDrafts } from './drafts-view.ts'

/**
 * The Annotations panel beside a thread (`page.annotations.list`): the same list as the composer's chip opens, with the
 * panel's header and its four states.
 */
export const AnnotationsPanelNoDeps = makeDraftsView({ name: 'AnnotationsPanel', frame: 'panel' })

export const AnnotationsPanel = AnnotationsPanelNoDeps.pipe(Component.provide([CallDrafts.layer, RestoreDrafts.layer]))

export default { component: AnnotationsPanel, events: IslandEvents } satisfies IslandModule
