import { layoutActions } from '@notrecode/docklayout/actions'
import { correlationPrefix, type PageAction, pageToolPrefix } from '@notrecode/webmcp/contracts'
import type { ShellMessage, ShellMessages, ShellModel } from './shell/shell-model.ts'
import { pageActions } from './shell-actions.ts'
import { WebCommands } from './ui-control/commands.ts'

/** A tool's action, and the typed command it stands for when it is one: the layout's own actions are not. */
export type ShellPageTool = PageAction<ShellMessage> & { readonly command?: string }

/**
 * The page actions WebMCP registers: the shell's (`shell-actions.ts`, the list the command palette shows too) and the
 * layout's (`layoutActions`, @notrecode/docklayout) lifted into the shell's `GotPanelsMessage`. A control drawn without
 * a declaration is a gap: add it to `shell-actions.ts` next to the palette row. Loaded with the WebMCP bridge only.
 *
 * The shell's tool list is the command catalogue (`ui-control/commands.ts`) filtered to the commands an agent may run, so
 * a tool exists exactly when a command with authority `any` exists: a name, an input Schema and an authority are declared
 * once, and a human-only command is not a tool by construction rather than by a second flag. Each of those actions keeps
 * the command id it stands for, so the call runs through the page's controller instead of its Messages directly.
 */
export const shellPageActions = (m: ShellMessages, model: () => ShellModel): ReadonlyArray<ShellPageTool> => {
  let calls = 0
  // The actions now, a plugin's page commands included: an `any` command is a tool, a `human` one is not.
  const actions = pageActions()
  return [
    ...WebCommands.of(actions)
      .filter(command => command.authority === 'any')
      .flatMap(command => {
        const action = actions.find(candidate => `page.${candidate.name}` === command.id)
        return action === undefined ? [] : [action]
      })
      .map((action): ShellPageTool => ({
        name: action.name,
        title: action.title,
        description: action.description,
        input: action.input,
        command: WebCommands.id(action.name),
        ...(action.readOnly === undefined ? {} : { readOnly: action.readOnly }),
        ...(action.destructive === undefined ? {} : { destructive: action.destructive }),
        messages: input => action.run({ m, model: model(), input, correlationId: `${correlationPrefix}${pageToolPrefix}${action.name}:${++calls}` }),
      })),
    ...layoutActions.map((action): ShellPageTool => ({
      ...action,
      messages: input => {
        const messages = action.messages(input)
        return typeof messages === 'string' ? messages : messages.map(message => m.GotPanelsMessage({ message }))
      },
    })),
  ]
}
