import { Command } from '@effect/ui'
import { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import { pageSettings } from '@notrecode/web-plugin/page-settings'
import { toasts } from '@notrecode/web-plugin/toast'
import { Effect, Schema } from 'effect'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { ShellMessage } from './shell-model.ts'

/**
 * Writes `web.searchPins` (`config.set`); every open page follows the change back (`shell-subscriptions.ts`). A refused
 * write puts the pins back as they were and says what to do.
 */
export class SaveSearchPins extends Command.Service<SaveSearchPins>()('shell/SaveSearchPins', {
  args: { pins: Schema.Array(SearchPin), before: Schema.Array(SearchPin) },
  success: ShellMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ pins, before }) =>
        pageSettings
          .of()
          .setInstallation({ key: 'web.searchPins', value: [...pins] })
          .pipe(
            Effect.provideService(KernelClient, client),
            // The page follows the setting back: an answer that put these pins again would undo a press made meanwhile.
            Effect.as(ShellMessage.MovedFocus()),
            Effect.catch(error =>
              Effect.sync(() => {
                toasts.show({ message: `The pinned results were not saved: ${describeError(error)} Pin it again once the server answers.` })
                return ShellMessage.ReceivedSearchPins({ pins: before })
              }),
            ),
          )
    }),
  )
}
