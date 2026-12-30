import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { pageCodeBlockActions } from '@notrecode/web-plugin/code-block-actions'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema, Stream } from 'effect'

/**
 * Whether this page is the server's own machine (`shell.overlays`, drawing nothing): the terminal plugin's part of the
 * generic answer the bar's Open in <app> reads. The read is `terminal.apps`, this plugin's own operation, and the answer
 * goes to `pageCodeBlockActions.answer`, which names no plugin: the bar draws a `local` button only where its own plugin
 * said yes, so a window on the server's screen is never offered to a page from another machine.
 *
 * One read, as the island mounts, and nothing after it: the machine's terminal app and the page's place do not change
 * under an open page, and a refused or failed read leaves the button hidden rather than shown and refused.
 */

const Nothing = Schema.Struct({})

/** What `terminal.apps` answers that this island reads: whether the page is the server's own machine. */
const Place = Schema.Struct({ here: Schema.Boolean })

const LocalMessage = UiSchema.TaggedEnum({ Answered: { here: Schema.Boolean }, Failed: {} })
type LocalMessage = typeof LocalMessage.Type

/** The one read: what `terminal.apps` says about this page, published where the bar looks. */
const read = Stream.succeed(LocalMessage.Failed()).pipe(
  Stream.concat(
    Stream.fromEffect(
      Effect.gen(function* () {
        const client = yield* KernelClient
        const answer = yield* client.invokeById('terminal.apps', {}, { readOnly: true }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Place)),
          Effect.catch(() => Effect.succeed({ here: false })),
        )
        yield* Effect.sync(() => pageCodeBlockActions.answer('terminal.apps', answer.here))

        return LocalMessage.Answered({ here: answer.here })
      }),
    ),
  ),
)

const Local = Html.component({ name: 'TerminalLocal', model: Nothing, message: LocalMessage, events: IslandEvents }).make({
  init: $ => $.set({}),
  subscriptions: () => [Subscription.make('read', read)],
  update: {
    // The answer is published by the read itself, so no message changes this model: it draws one hidden span.
    Answered: $ => $,
    Failed: $ => $,
  },
  view: h => h.span.attr('hidden', '').attr('data-part', 'terminal-local'),
})

export default { component: Local, events: IslandEvents } satisfies IslandModule
