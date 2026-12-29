import { Effect, Predicate, Schema } from 'effect'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { describeError, explainError } from '@notrecode/web-plugin/errors'
import { loadImage, refreshImage } from '@notrecode/threads/web/attachment-io'
import { LinkedFile } from '@notrecode/threads/web/timeline-facts'
import { type FullImageInput, type ImageInput, ThreadViewMessage } from './thread-view-part.ts'

/** Why a picture's read gave none: a stored file that is not a picture opens as a file; anything else says why it failed. */
const unreadable = (uri: string) => (error: unknown) =>
  Effect.succeed(
    Predicate.isTagged(error, 'NotAPicture') && Schema.is(LinkedFile)(error)
      ? ThreadViewMessage.FoundFile({ uri, file: { id: error.id, mediaType: error.mediaType, name: error.name } })
      : ThreadViewMessage.UnreadableImage({ uri, reason: explainError(error).said }),
  )

/** What a thread's pictures are read with. Loaded with the first picture, so a page that shows none carries none of it. */
export class ThreadPictures {
  static readonly thumb = (client: typeof KernelClient.Service, { uri, threadId, seq }: ImageInput) =>
    loadImage(client, { uri, threadId, size: 'thumbnail', ...(seq === undefined ? {} : { seq }) }).pipe(
      // An empty answer (a stored picture with no bytes left) would read as "being read" forever.
      Effect.map(dataUrl =>
        dataUrl === ''
          ? ThreadViewMessage.UnreadableImage({ uri, reason: 'The server no longer holds this picture.' })
          : ThreadViewMessage.LoadedThumb({ uri, dataUrl }),
      ),
      Effect.catch(unreadable(uri)),
    )

  static readonly again = (client: typeof KernelClient.Service, input: { readonly uri: string; readonly src: string; readonly threadId: string }) =>
    refreshImage(client, input).pipe(
      Effect.map(dataUrl => ThreadViewMessage.LoadedThumb({ uri: input.uri, dataUrl })),
      Effect.catch(unreadable(input.uri)),
    )

  static readonly full = (client: typeof KernelClient.Service, { uri, threadId, after, seq }: FullImageInput) =>
    loadImage(client, {
      uri,
      threadId,
      size: 'full',
      // A save hands what it got to the browser's own link, which follows another origin's address instead of saving
      // it: the bytes themselves come here for Copy and Download.
      ...(after === 'copy' || after === 'download' ? { as: 'bytes' as const } : {}),
      ...(seq === undefined ? {} : { seq }),
    }).pipe(
      Effect.map(dataUrl => ThreadViewMessage.LoadedFull({ uri, dataUrl, after })),
      Effect.catch(error =>
        Effect.succeed(
          after === 'ahead'
            ? ThreadViewMessage.LoadedFull({ uri, dataUrl: '', after })
            : ThreadViewMessage.Failed({ message: `could not read the image: ${describeError(error)}` }),
        ),
      ),
    )
}
