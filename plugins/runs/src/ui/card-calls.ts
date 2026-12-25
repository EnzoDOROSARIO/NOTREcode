import { askPerson } from '@notrecode/web-plugin/ask-person'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { copyText } from '@notrecode/web-plugin/clipboard'
import type { PageDialog } from '@notrecode/web-plugin/dialog'
import { explainError } from '@notrecode/web-plugin/errors'
import { Effect, Option, Schema } from 'effect'
import { RunControlMessage } from './run-control-part.ts'

/** The fields of a `participants.resolve` answer the receipt needs: the id and its display name. */
const ResolvedNames = Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, name: Schema.String })) })

/**
 * What the run control part needs only once its card is drawn: a held run's buttons and the name on a receipt. Part of the
 * card's chunk (`run-control-component.ts`), so the page's first load carries none of it
 * (`apps/web/test/bundle-budget.test.ts`).
 */
export class CardCalls {
  /**
   * Trusts a held run's project once a person said yes in the page dialog, through the operation setup's own button calls.
   * The server then checks the runs held for that project again: one it can start starts by itself, and the card of any
   * other says what to do next.
   */
  static readonly trustHeldProject = (
    client: Pick<KernelClient['Service'], 'invokeById'>,
    dialogs: PageDialog['Service'],
    project: string,
  ): Effect.Effect<RunControlMessage> =>
    askPerson<RunControlMessage | 'yes'>(dialogs, {
      plugin: 'runs',
      title: 'Trust this project?',
      body: `${project}\n\nNOTREcode will load this folder's config, plugins and hooks. They can run commands on this machine. The waiting turn is then checked again.`,
      confirmLabel: 'Trust',
      tone: 'primary',
      yes: 'yes',
      no: RunControlMessage.Delivered(),
      busy: message => RunControlMessage.Failed({ message, tag: '' }),
    }).pipe(
      Effect.flatMap(answer =>
        answer === 'yes'
          ? client.invokeById('trust.grant', { project, confirm: true }).pipe(
              Effect.as(RunControlMessage.Delivered()),
              Effect.catch(error => {
                const said = explainError(error)
                return Effect.succeed(RunControlMessage.Failed({ message: said.text, tag: said.tag }))
              }),
            )
          : Effect.succeed(answer),
      ),
    )

  /** The held run's command onto the clipboard; a page that may not write there says to copy it by hand. */
  static readonly copyHeldCommand = (command: string): Effect.Effect<RunControlMessage> =>
    copyText(command).pipe(
      Effect.map(copied =>
        copied
          ? RunControlMessage.CopiedHeld()
          : RunControlMessage.Failed({ message: 'Could not copy the command: select it above and copy it by hand.', tag: '' }),
      ),
    )

  /**
   * A participant's display name: `participants.resolve`, falling back to the id when the plugin is off or refuses.
   */
  static readonly participantName = (client: Pick<KernelClient['Service'], 'invokeById'>, participant: string): Effect.Effect<string> =>
    client.invokeById('participants.resolve', { ids: [participant] }, { readOnly: true }).pipe(
      Effect.map(answer =>
        Option.match(Schema.decodeUnknownOption(ResolvedNames)(answer), {
          onNone: () => participant,
          onSome: ({ profiles }) => profiles.find(profile => profile.participant === participant)?.name ?? participant,
        }),
      ),
      Effect.match({ onFailure: () => participant, onSuccess: name => name }),
    )
}
