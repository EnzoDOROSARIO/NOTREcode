import { css } from '@notrecode/design/css'
import { Component, Mount } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import { KernelClient } from '@notrecode/web-plugin/client'
import { loadChunk } from '@notrecode/web-plugin/chunk-load'
import { Attachments } from '@notrecode/threads/web/attachments'
import type { AnswerFiles } from '@notrecode/threads/contracts/answer-files'

const io = loadChunk(() => import('@notrecode/threads/web/attachment-io'))

/** A stored picture's small copy, read as the thread reads those of a message; its name stands in until it is there. */
export const StoredPicture = Mount.make(
  'AnswerStoredPicture',
  { args: { uri: Schema.String, threadId: Schema.String } },
  (image: HTMLImageElement, { uri, threadId }) =>
    Effect.gen(function* () {
      const client = yield* KernelClient
      const api = yield* io
      image.src = yield* api.loadImage(client, { uri, threadId, size: 'thumbnail' })
    }).pipe(Effect.ignore, Effect.as(Component.noop)),
)
const pictures = css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, marginTop: 1 })
const picture = css.class({ maxWidth: '160px', maxHeight: '120px', objectFit: 'contain', color: 'fg-muted', fontSize: 'xs' })

/** The pictures a given answer came with; its other files are named in the answer's words. */
export const answerPictures = <M>(h: Html.H<M>, options: { readonly files: typeof AnswerFiles.Type | undefined; readonly threadId: string }) => {
  const images = (options.files ?? []).filter(file => Attachments.isImage(file.mediaType ?? ''))
  return images.length === 0
    ? []
    : [
        h.div
          .attr('data-answer-pictures', '')
          .class(pictures)
          .children(
            ...images.map(file =>
              h.img
                .key(file.uri)
                .class(picture)
                .attr('alt', file.name ?? 'Attached picture')
                .onMount(StoredPicture({ uri: file.uri, threadId: options.threadId })),
            ),
          ),
      ]
}
