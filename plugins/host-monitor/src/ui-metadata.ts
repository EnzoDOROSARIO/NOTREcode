import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Host panel: this machine's CPU, memory, load, disk and network with their history, what maocode causes on it, and
 * every process with its maocode owner, as Activity Monitor, btop and Stats show a machine
 * (`docs/research/host-performance-2026-12-05.md`). Installation-wide, so it opens with or without a thread.
 */
export const hostPanel = {
  _tag: 'PanelKind',
  plugin: 'host-monitor',
  id: 'host',
  title: 'Host',
  description: 'This machine’s CPU, memory, disk and network, and what maocode runs on it.',
  icon: 'activity',
  multiple: false,
  keywords: 'performance cpu memory ram load disk network processes activity monitor top htop btop kill',
  source: { _tag: 'Island', module: '@maocode/host-monitor/ui/host' },
} satisfies UiContribution

export const hostMonitorUi = [hostPanel] satisfies ReadonlyArray<UiContribution>
