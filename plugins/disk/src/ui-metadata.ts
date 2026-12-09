import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Storage panel: the volume and its floor, each thread's workspace ranked by what reclaiming it would free, the
 * shared caches, and the preview receipt a person confirms. Installation-wide (it reads every thread's workspace), so it
 * opens with or without a thread, in the rail, and two instances keep their own receipt and selection
 * (`docs/research/disk-usage-2026-12-07.md`).
 */
export const diskPanel = {
  _tag: 'PanelKind',
  plugin: 'disk',
  id: 'disk',
  title: 'Storage',
  description: 'What the threads and the shared caches cost, and what reclaiming them would really free.',
  icon: 'package',
  rail: true,
  multiple: true,
  keywords: 'disk space storage cleanup reclaim prune workspace node_modules cache volume free space',
  source: { _tag: 'Island', module: '@maocode/disk/ui/panel' },
} satisfies UiContribution

export const diskUi = [diskPanel] satisfies ReadonlyArray<UiContribution>
