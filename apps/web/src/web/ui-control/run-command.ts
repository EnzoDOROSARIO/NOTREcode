import { Effect } from 'effect'
import type { ShellAction } from '../shell-actions.ts'
import type { ShellMessage, ShellMessages, ShellModel } from '../shell/shell-model.ts'
import { pageRegistry } from '../shell/page-registry.ts'
import { WebCommands } from './commands.ts'
import { WebKeys } from './key-bindings.ts'
import { makeWebUiController } from './controller.ts'
import type { PaletteCommand } from '@notrecode/web-plugin/palette-command'
import { webPlaceOf, webUiSnapshot } from './snapshot.ts'

/**
 * The page's own rows and keys, run the way a WebMCP call is (golden rule 12): a palette row and a key press name one
 * controller command id and the controller applies it -- decoded input, authority, precondition, one record -- instead of
 * calling the action behind it. Loaded with the shell actions' chunk, so the controller and the catalogue stay out of the
 * entry chunk.
 */

/**
 * One command, run as a click's: the controller sends the Messages the action sends to `dispatch`, which applies them
 * before the controller reads the frame again. Every step is synchronous once the actions are here. Returns the refusal
 * the palette shows, with its next step, or `''`.
 */
export const runPageCommand = (options: {
  readonly command: PaletteCommand
  readonly actions: ReadonlyArray<ShellAction>
  readonly messages: ShellMessages
  readonly model: () => ShellModel
  readonly dispatch: (messages: ReadonlyArray<ShellMessage>) => void
}): string =>
  Effect.runSync(
    makeWebUiController({
      model: options.model,
      url: () => globalThis.location.href,
      commands: () => WebCommands.of(options.actions),
      action: name => options.actions.find(each => each.name === name),
      messages: options.messages,
      dispatch: messages => Effect.sync(() => options.dispatch(messages)),
    }).pipe(
      Effect.flatMap(controller => controller.run(options.command.id, options.command.input, { _tag: 'human' })),
      Effect.as(''),
      Effect.catchTag('UiCommandRefused', refused => Effect.succeed(`${refused.message} ${refused.hint}`)),
    ),
  )

/**
 * The command a key press runs on this frame (`WebCommands.key`), read from the frame a driver reads, then a plugin page
 * command's own key (`PageCommand.keys`, never one the page keeps); `undefined` for none.
 */
export const keyCommand = (options: {
  readonly model: ShellModel
  readonly keys: string
  readonly actions: ReadonlyArray<ShellAction>
}): PaletteCommand | undefined => {
  const binding =
    WebCommands.key({ snapshot: webUiSnapshot(options.model, webPlaceOf(globalThis.location.href), 0), keys: options.keys, actions: options.actions }) ??
    WebKeys.contributed(pageRegistry.pageCommands()).bindings.find(each => each.keys === options.keys)
  return binding === undefined ? undefined : { id: binding.command, input: {} }
}
