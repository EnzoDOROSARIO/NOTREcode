import type { WebClientModule } from '@notrecode/web-plugin/web-client'
import { Effect, Option } from 'effect'

/** A page of messages is read while a person looks at grey rows: it leaves at once, never behind the page's side reads. */
const messagesAtOnce: WebClientModule = Effect.succeed(
  Option.some({
    wrap: client => Effect.succeed(client),
    forget: Effect.void,
    // `messagesList.id`, written out: the contracts would come along in the page's first load.
    readsAtOnce: ['messages.list'],
  }),
)

export default messagesAtOnce
