import { type ArtifactPutInput, artifactsPut } from '@notrecode/artifacts/contracts'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema, type Types } from 'effect'
import { Base64 } from 'effect/encoding'
import type { StoredImage } from './contracts.ts'

/** Why images could not be stored: the artifacts plugin is off, or it refused the bytes. */
export class ImagesUnavailable extends Schema.TaggedError<ImagesUnavailable>()('ImagesUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export interface ImageToStore {
  readonly data: Uint8Array
  readonly mediaType: string
  readonly name: string
}

/**
 * Store images through `artifacts.put`, tagged with the caller's thread, so guards on `artifacts.put` apply and the
 * artifacts plugin attaches them to the next model request. They expire with the artifacts retention, like screenshots.
 */
export const storeImages = Effect.fn('tweet context store images')(function* (images: ReadonlyArray<ImageToStore>) {
  if (images.length === 0) return []
  const kernel = yield* Kernel
  const thread = (yield* CurrentInvocation).scope.thread
  const stored = yield* Effect.forEach(images, image => {
    const put: Types.Mutable<ArtifactPutInput> = { base64: Base64.encode(image.data), name: image.name, mediaType: image.mediaType }
    if (thread !== undefined) put.thread = thread
    return kernel.invoke(artifactsPut, put).pipe(
      Effect.map((artifact): StoredImage => ({ uri: artifact.uri, mediaType: artifact.mediaType, name: image.name, size: artifact.size })),
      Effect.mapError(error =>
        error._tag === 'ResolutionError' && error.kind === 'UnknownOperation'
          ? new ImagesUnavailable({
              message: 'images cannot be stored: the artifacts plugin is off',
              hint: 'Turn it on with `notre plugins enable artifacts`, then retry.',
            })
          : new ImagesUnavailable({
              message: `images could not be stored: ${error.message}`,
              hint: 'hint' in error && typeof error.hint === 'string' ? error.hint : 'Check `notre artifacts list` and the artifacts settings, then retry.',
            }),
      ),
    )
  })
  yield* Effect.annotateCurrentSpan({ 'tweet_context.images': stored.length })

  return stored
})
