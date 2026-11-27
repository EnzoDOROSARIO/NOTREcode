import { layoutActions } from '@maocode/docklayout/actions'
import { correlationPrefix, type PageAction, pageToolPrefix } from '@maocode/webmcp/contracts'
import type { ShellMessage, ShellMessages, ShellModel } from './main.ts'
import { shellActions } from './shell-actions.ts'

/**
 * The page actions WebMCP registers: the shell's (`shell-actions.ts`, the list the command palette shows too) and the
 * layout's (`layoutActions`, @maocode/docklayout) lifted into the shell's `GotPanelsMessage`. A control drawn without
 * a declaration is a gap: add it to `shell-actions.ts` next to the palette row. Loaded with the WebMCP bridge only.
 */
export const shellPageActions = (m: ShellMessages, model: () => ShellModel): ReadonlyArray<PageAction<ShellMessage>> => {
  let calls = 0
  return [
    ...shellActions
      .filter(action => action.webmcpLocal)
      .map((action): PageAction<ShellMessage> => ({
        name: action.name,
        title: action.title,
        description: action.description,
        input: action.input,
        ...(action.readOnly === undefined ? {} : { readOnly: action.readOnly }),
        ...(action.destructive === undefined ? {} : { destructive: action.destructive }),
        messages: input => action.run({ m, model: model(), input, correlationId: `${correlationPrefix}${pageToolPrefix}${action.name}:${++calls}` }),
      })),
    ...layoutActions.map((action): PageAction<ShellMessage> => ({
      ...action,
      messages: input => {
        const messages = action.messages(input)
        return typeof messages === 'string' ? messages : messages.map(message => m.GotPanelsMessage({ message }))
      },
    })),
  ]
}
