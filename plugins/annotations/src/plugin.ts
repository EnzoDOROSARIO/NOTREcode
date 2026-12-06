import { contribute, definePlugin, whenLoaded } from '@maocode/kernel'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import { migrate } from '@maocode/storage'
import { MessageAttachmentFailed, messagesSend, Quotes } from '@maocode/threads/contracts'
import { Effect, PubSub } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  annotationsAdd,
  annotationsList,
  annotationsRemove,
  annotationsReveal,
  annotationsSend,
  annotationsUpdate,
  annotationsWatch,
  operations,
} from './contracts.ts'
import { type DraftChange, makeDrafts } from './drafts.ts'
import { exposures } from './exposures.ts'
import { makeStore, migrations } from './store.ts'
import { annotationsPanel, composerChip, pageCommands, selectionLayer } from './ui-metadata.ts'

/**
 * Annotations, ported from DSH's chat annotations (`@dshfiles/chat`, MIT): draft quotes with comments on a thread, in
 * this plugin's SQLite table, that ride with the person's next message as quote parts. The send path is a contribution
 * to `messages.send`: `prepare` adds the caller's drafts to the message, `finalize` settles them once it is written, so a
 * send that fails keeps them. The timeline layer, the composer chip and the list are its islands (`./ui/*`).
 */
export const annotationsPlugin = () =>
  definePlugin({
    id: 'annotations',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'annotations', migrations })
      const changes = yield* PubSub.unbounded<DraftChange>()
      const drafts = makeDrafts({ store: makeStore(sql), changes })
      return [
        contribute(annotationsList).impl({ name: 'sqlite', strength: 'default', run: drafts.list }),
        contribute(annotationsAdd).impl({ name: 'sqlite', strength: 'default', run: drafts.add }),
        contribute(annotationsUpdate).impl({ name: 'sqlite', strength: 'default', run: drafts.update }),
        contribute(annotationsRemove).impl({ name: 'sqlite', strength: 'default', run: drafts.remove }),
        contribute(annotationsReveal).impl({ name: 'sqlite', strength: 'default', run: drafts.reveal }),
        contribute(annotationsSend).impl({ name: 'sqlite', strength: 'default', run: drafts.send }),
        contribute(annotationsWatch).impl({ name: 'pubsub', strength: 'default', run: drafts.watch }),
        whenLoaded(
          contribute(messagesSend).prepare({
            name: 'annotations-attach',
            map: input =>
              drafts.quotesFor(input.thread).pipe(
                Effect.map(quotes => (quotes.length === 0 ? input : { ...input, parts: [...input.parts, ...quotes] })),
                // Never a send that silently drops the person's annotations: it fails, and the drafts wait for a retry.
                Effect.mapError(error => new MessageAttachmentFailed({ message: `the annotations could not be attached: ${error.message}`, hint: error.hint })),
              ),
          }),
        ),
        whenLoaded(
          contribute(messagesSend).finalize({
            name: 'annotations-sent',
            // The message is written: a draft that could not be settled stays in the list, where its × removes it.
            map: output =>
              drafts.sent(output.thread, Quotes.of(output.parts)).pipe(
                Effect.catchCause(cause => Effect.logWarning('the sent annotations stayed in the drafts', cause)),
                Effect.as(output),
              ),
          }),
        ),
        exposures,
        contributeUi({ plugin: 'annotations', entries: [selectionLayer, composerChip, annotationsPanel, ...pageCommands] }),
      ]
    }),
  })
