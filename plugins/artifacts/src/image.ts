import { Effect, Schema } from 'effect'

/** sharp could not be imported (a platform without its prebuilt libvips, a Worker) or could not read the bytes. */
class ImageLibraryUnavailable extends Schema.TaggedError<ImageLibraryUnavailable>()('ImageLibraryUnavailable', {
  detail: Schema.String,
  hint: Schema.String,
}) {}

const unavailable = (cause: unknown) =>
  new ImageLibraryUnavailable({
    detail: String(cause),
    hint: 'run notrecode where the sharp image library installs (macOS, Linux), or send a PNG, JPEG, GIF or WebP it can decode',
  })

/**
 * The one image library of the server: sharp (libvips), imported on the first image a call resizes or renders, so a
 * process that never touches one pays nothing at boot. Whiteboard's PNG export and the artifact thumbnails share it.
 */
export const loadSharp = Effect.tryPromise({ try: () => import('sharp').then(module => module.default), catch: unavailable })

/** A still WebP no wider and no taller than `maxSide`, oriented as its EXIF says; a smaller image keeps its own size. */
export const thumbnailOf = Effect.fn('image thumbnail')(function* (input: { readonly bytes: Uint8Array; readonly maxSide: number }) {
  const sharp = yield* loadSharp
  const resized = yield* Effect.tryPromise({
    try: () =>
      sharp(input.bytes)
        .rotate()
        .resize({ width: input.maxSide, height: input.maxSide, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer({ resolveWithObject: true }),
    catch: unavailable,
  })
  yield* Effect.annotateCurrentSpan({ 'image.thumbnail.bytes': resized.data.byteLength })

  return { bytes: new Uint8Array(resized.data), mediaType: 'image/webp', width: resized.info.width, height: resized.info.height }
})
