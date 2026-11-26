import { accountsScreen } from './accounts.ts'
import { budgetsScreen } from './budgets.ts'
import { checkpointsScreen } from './checkpoints.ts'
import { healthScreen } from './health.ts'
import { pluginsScreen } from './plugins.ts'
import { portalsScreen } from './portals.ts'
import { teamScreen } from './team.ts'
import { processesScreen } from './processes.ts'
import { usageScreen } from './usage.ts'
import { workspacesScreen } from './workspaces.ts'
import type { ScreenSpec } from './spec.ts'

/**
 * Every screen the TUI offers, each opening from the palette and from its `/slash` name. A new screen is one spec file
 * (`screens/<name>.ts`, naming the operation it loads, its row formatter and its row action keys) plus its line here.
 */
export const screens: ReadonlyArray<ScreenSpec> = [
  healthScreen,
  checkpointsScreen,
  workspacesScreen,
  processesScreen,
  usageScreen,
  budgetsScreen,
  pluginsScreen,
  portalsScreen,
  accountsScreen,
  teamScreen,
]

export const screenOf = (id: string): ScreenSpec | undefined => screens.find(screen => screen.id === id)
