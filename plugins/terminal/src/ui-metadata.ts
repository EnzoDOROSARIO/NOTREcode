import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The terminal panel (DSH's terminal drawer, VS Code's integrated terminal): a shell for the thread it opens on, in the
 * layout's bottom dock by default. Several may be open; each instance keeps its own shell.
 */
export const terminalPanel = {
  _tag: 'PanelKind',
  plugin: 'terminal',
  id: 'terminal',
  title: 'Terminal',
  description: 'A shell in the thread’s workspace that survives reloads and restarts.',
  icon: 'terminal',
  multiple: true,
  opensIn: 'bottom',
  paletteLabel: 'Open a terminal',
  keywords: 'shell console pty command line',
  source: { _tag: 'Island', module: '@maocode/terminal/ui/terminal' },
} satisfies UiContribution
