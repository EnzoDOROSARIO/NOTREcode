import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Activity: runs, decisions, traces and failures across the installation, so no param; two panels keep their own filters. */
export const activityPanel = {
  _tag: 'PanelKind',
  plugin: 'activity',
  id: 'activity',
  title: 'Activity',
  icon: 'activity',
  multiple: false,
  description: 'Runs, decisions, traces and failures across this installation, newest first.',
  source: { _tag: 'Island', module: '@maocode/activity/ui/activity' },
} satisfies UiContribution
