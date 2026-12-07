import { Effect } from 'effect'
import type { Artifact } from './contracts.ts'
import { thumbnailOf } from './image.ts'
import { imageSizeOf } from './image-size.ts'

/** The longest side a thumbnail keeps: a timeline tile or a media grid row never draws one larger. */
const thumbnailSide = 256

/** Thumbnails kept in memory, by artifact id: about 10 kB each, so the cache stays a few megabytes. */
const cachedThumbnails = 256

interface Thumbnail {
  readonly bytes: Uint8Array
  readonly facts: { readonly mediaType: string; readonly width: number | null; readonly height: number | null; readonly hint: string | null }
}

const original = (artifact: Artifact, bytes: Uint8Array, hint: string | null): Thumbnail => {
  const size = imageSizeOf(bytes)
  return { bytes, facts: { mediaType: artifact.mediaType, width: size?.width ?? null, height: size?.height ?? null, hint } }
}

/**
 * Small images for `artifacts.get` with `include: "thumbnail"`. An artifact id is the digest of its bytes, so a
 * thumbnail never goes stale: each one is made once and kept by id (least recently used out first). An image already
 * within the side is sent as it is; one the image library cannot read is sent whole, with the reason.
 */
export const makeThumbnails = () => {
  const cache = new Map<string, Thumbnail>()

  const remember = (id: string, thumbnail: Thumbnail) => {
    cache.delete(id)
    cache.set(id, thumbnail)
    for (const oldest of cache.keys()) {
      if (cache.size <= cachedThumbnails) break
      cache.delete(oldest)
    }
    return thumbnail
  }

  const of = (input: { readonly artifact: Artifact; readonly bytes: Uint8Array }): Effect.Effect<Thumbnail> =>
    Effect.suspend(() => {
      const cached = cache.get(input.artifact.id)
      if (cached !== undefined) return Effect.succeed(remember(input.artifact.id, cached))
      if (!input.artifact.mediaType.startsWith('image/'))
        return Effect.succeed(original(input.artifact, input.bytes, `${input.artifact.mediaType} is not an image: these are the stored bytes.`))
      const size = imageSizeOf(input.bytes)
      if (size !== undefined && size.width <= thumbnailSide && size.height <= thumbnailSide)
        return Effect.succeed(remember(input.artifact.id, original(input.artifact, input.bytes, null)))
      return thumbnailOf({ bytes: input.bytes, maxSide: thumbnailSide }).pipe(
        Effect.map(resized =>
          remember(input.artifact.id, {
            bytes: resized.bytes,
            facts: { mediaType: resized.mediaType, width: resized.width, height: resized.height, hint: null },
          }),
        ),
        Effect.catch(error =>
          Effect.succeed(
            original(
              input.artifact,
              input.bytes,
              `this server cannot resize images (${error.detail}): these are the stored bytes; run maocode where the sharp image library installs (macOS, Linux) for small thumbnails.`,
            ),
          ),
        ),
      )
    })

  return { of }
}
