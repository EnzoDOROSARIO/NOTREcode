import type { UiContribution } from '@maocode/docklayout/contracts'

/**
 * The thread panel's regions as slots (golden rule 1, VISION 1.30 and 10.56): the panel draws its header, its body and
 * its composer through `resolveSlot`, its own content one core item in each, so a plugin reorders (`before`/`after`),
 * extends or replaces (`replace`) any of them from `ui.contributions` alone and the panel's view never learns which.
 *
 * The names are the panel's own, not the shell's: a thread panel is drawn once per tab, and each of its regions twice on
 * one page (two tabs). The shell passes the panel and the thread as the region's instance key (`shell-view.ts`), so two
 * tabs keep their own plugin items' state.
 */

/** The regions, by the name a plugin says in `contributeUi`: `thread.<part>`. */
export const ThreadRegions = {
  header: 'thread.header',
  body: 'thread.body',
  composer: 'thread.composer',
} as const
export type ThreadRegions = typeof ThreadRegions

/** One region's name: what `data-ui-region` carries and what a plugin fills. */
export type ThreadRegionName = ThreadRegions[keyof ThreadRegions]

type ThreadSlotItem = Extract<UiContribution, { readonly _tag: 'SlotItem' }>

/** One core item: the panel's own content in a region, declared as data so the TUI, the palette and an agent read it. */
const coreItem = (slot: ThreadRegionName, id: string, rank: number): ThreadSlotItem => ({
  _tag: 'SlotItem',
  plugin: 'core',
  slot,
  id,
  rank,
  source: { _tag: 'Builtin', id: `${slot}/${id}` },
})

/**
 * The panel's own content, as the items it stands in for. `rank` is the order the panel drew them in: the lead control,
 * the title and the model chip above the panel's actions and its run state; the first-run card and the landing list
 * above the timeline, the run's card, the review and the archive holds; plan mode above the composer.
 */
export const threadCoreItems: ReadonlyArray<ThreadSlotItem> = [
  coreItem(ThreadRegions.header, 'core:lead', 100),
  coreItem(ThreadRegions.header, 'core:title', 200),
  coreItem(ThreadRegions.header, 'core:model', 300),
  coreItem(ThreadRegions.header, 'core:context', 400),
  coreItem(ThreadRegions.header, 'core:budget', 500),
  coreItem(ThreadRegions.header, 'core:goal', 600),
  coreItem(ThreadRegions.header, 'core:actions', 700),
  coreItem(ThreadRegions.header, 'core:branches', 800),
  coreItem(ThreadRegions.header, 'core:wake', 900),
  coreItem(ThreadRegions.header, 'core:commands', 1000),
  coreItem(ThreadRegions.header, 'core:run-state', 1100),
  coreItem(ThreadRegions.body, 'core:landing', 100),
  coreItem(ThreadRegions.body, 'core:onboarding', 200),
  coreItem(ThreadRegions.body, 'core:timeline', 300),
  coreItem(ThreadRegions.body, 'core:run-control', 400),
  coreItem(ThreadRegions.body, 'core:review', 500),
  coreItem(ThreadRegions.body, 'core:holds', 600),
  coreItem(ThreadRegions.composer, 'core:plan', 100),
  coreItem(ThreadRegions.composer, 'core:composer', 200),
]
