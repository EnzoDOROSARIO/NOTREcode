import type { Panel } from '@maocode/docklayout/tree'
import type { PanelHeaderAction } from '@maocode/docklayout/ui/view'
import type { PageCommand, PanelAction } from '@maocode/runtime-contracts/ui'
import { iconMasks, isMask } from '@maocode/web-plugin/icons'
import type { PaletteCommand } from '../ui-control/palette-command.ts'
import type { ShellRegistry } from './shell-layout.ts'

/** Whether a command acts on the focused thread: it says so, or its run names `{threadId}`. */
const actsOnThread = (command: PageCommand): boolean =>
  command.needsThread === true || Object.values(command.run._tag === 'OpenPanel' ? (command.run.params ?? {}) : command.run.input).includes('{threadId}')

/**
 * Why an action cannot run now, in the person's words: its command acts on a thread and none is focused. A command no
 * plugin contributed is the shell's own (`page.panel.open`), which runs anywhere.
 */
const blockedBy = (options: { readonly action: PanelAction; readonly commands: ReadonlyArray<PageCommand>; readonly threadId: string }) => {
  const command = options.commands.find(entry => entry.id === options.action.command)
  if (command === undefined) return undefined
  return actsOnThread(command) && options.threadId === '' ? `${options.action.title}: open a thread first` : undefined
}

/**
 * A panel's actions as its kind declares them (`PanelKind.actions`), for the frame round it: each runs its page command
 * the way a palette row does (`run`, the shell's `PressedCommand`), so a click, a key and a WebMCP call take one path.
 */
const actionsOf = <M>(options: {
  readonly registry: ShellRegistry
  readonly panel: Panel
  readonly threadId: string
  readonly run: (command: PaletteCommand) => M
}): ReadonlyArray<PanelHeaderAction<M>> => {
  const declared = options.registry.kind(options.panel.kind)?.actions ?? []
  if (declared.length === 0) return []
  const commands = options.registry.pageCommands()
  return declared.map(action => ({
    id: action.id,
    title: action.title,
    icon: action.icon !== undefined && isMask(action.icon) ? iconMasks[action.icon] : undefined,
    primary: action.primary === true,
    disabled: blockedBy({ action, commands, threadId: options.threadId }),
    message: options.run({ id: action.command, input: action.input ?? {} }),
  }))
}

export class PanelActions {
  static readonly actsOnThread = actsOnThread
  static readonly of = actionsOf
}
