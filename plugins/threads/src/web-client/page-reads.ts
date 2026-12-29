import type { WebClientModule } from '@notrecode/web-plugin/web-client'
import { Effect, Option } from 'effect'

/**
 * What a person looks at while it is read leaves at once, never behind the page's side reads: a page of messages (grey
 * rows until then) and a picture they opened or point at. The thread lists and their rows' facts were over half of what a
 * reload heard again; they name threads, so only the tab keeps them, never the device.
 */
const pageReads: WebClientModule = Effect.succeed(
  Option.some({
    wrap: client => Effect.succeed(client),
    forget: Effect.void,
    // Operation ids written out: the contracts would come along in the page's first load.
    readsAtOnce: ['messages.list', 'fs.readImage'],
    keptInTab: ['threads.list', 'threads.facts'],
  }),
)

export default pageReads
