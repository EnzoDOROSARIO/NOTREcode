import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The thread parameter the Deliverables panel reads (`IslandParams`): the thread whose files it lists, so two panels of
 * two threads show their own deliverables, and no panel borrows another thread's.
 */
export const deliverablesThreadParam = 'threadId'

/**
 * The Deliverables panel (`VISION.md` line 118, "a view of deliverables"; `COMPARISON.md` "Rich artifacts"): one
 * thread's stored files, newest first, each previewed as an image, as text or as a page in the sandboxed frame the
 * conversation's cards use. Its kind is declared next to the plugin and its code is the island the page fetches from
 * `@maocode/artifacts/ui/deliverables` when a panel first draws it, never with the page's first load.
 *
 * `multiple: true`: the kind takes the `threadId` panel parameter, so a panel exists per thread (writing plugins, rule
 * 7), and two of them keep their own open preview and their own scroll place.
 */
export const deliverablesPanel = {
  _tag: 'PanelKind',
  plugin: 'artifacts',
  id: 'deliverables',
  title: 'Deliverables',
  description: 'Files agents stored or a message attached, with a preview of each.',
  icon: 'package',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/artifacts/ui/deliverables' },
} satisfies UiContribution
