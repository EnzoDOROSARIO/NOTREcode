import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Branch map: every agent's jj branch as one ray off main, live work on one side and parked work on the other. Two
 * panels keep their own orientation, selection and camera.
 */
export const branchMapPanel = {
  _tag: 'PanelKind',
  plugin: 'branch-map',
  id: 'branch-map',
  title: 'Branch map',
  icon: 'branch',
  multiple: true,
  description: 'Every agent’s branch off main, coloured by what it needs: an answer, a conflict fixed, a landing, or nothing yet.',
  keywords: 'branch map stack jj bookmarks agents waiting conflicts landing graph',
  params: ['threadId'],
  source: { _tag: 'Island', module: '@notrecode/branch-map/ui/branch-map' },
} satisfies UiContribution
