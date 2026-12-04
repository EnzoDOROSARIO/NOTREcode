import { Effect, Result, Schema } from 'effect'
import { TweetContextFailed, TweetLimits } from './contracts.ts'

/**
 * Pure parsing and frame selection for public X posts; no I/O. Ported from `@dshfiles/tweet-context` 0.1.0
 * `src/tweet-model.ts` (MIT); the DSH content-block renderer is not carried (the operation output is the result).
 */

/** A string `new URL` parses, kept as the string the API sent. */
const parseableUrl = Schema.makeFilter((value: string) => (URL.canParse(value) ? true : 'Expected a full URL.'))
const urlString = Schema.String.check(Schema.isMaxLength(2_048)).check(parseableUrl)
const trimmedUrlString = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2_048)).check(parseableUrl)

const videoFormatSchema = Schema.Struct({
  url: urlString,
  container: Schema.String.check(Schema.isMaxLength(32)),
  codec: Schema.optional(Schema.String.check(Schema.isMaxLength(32))),
  bitrate: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0))),
})
const videoSchema = Schema.Struct({
  duration: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(3_600)),
  formats: Schema.Array(videoFormatSchema).check(Schema.isMaxLength(32)),
})
const photoSchema = Schema.Struct({
  url: urlString,
  altText: Schema.optional(Schema.String.check(Schema.isMaxLength(12_000))),
})
const mediaSchema = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      all: Schema.optional(Schema.Array(Schema.Unknown)),
      photos: Schema.optional(Schema.Array(Schema.Unknown)),
      videos: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
)
const postIdSchema = Schema.optional(Schema.String.check(Schema.isPattern(/^\d{1,25}$/)))
export const FxPost = Schema.Struct({
  id: postIdSchema,
  text: Schema.String.check(Schema.isMaxLength(100_000)),
  created_at: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  author: Schema.Struct({
    id: postIdSchema,
    name: Schema.String.check(Schema.isMaxLength(300)),
    screen_name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
  media: mediaSchema,
})
const quotedPostSchema = Schema.Struct({ ...FxPost.fields, quote: Schema.optional(Schema.Unknown) })
/** FxEmbed's `/2/thread/<id>` answer, as far as this plugin reads it. */
export const FxThreadResponse = Schema.Struct({
  code: Schema.Number.check(Schema.isInt()),
  status: quotedPostSchema,
  thread: Schema.optional(Schema.NullOr(Schema.Array(FxPost).check(Schema.isMaxLength(200)))),
})
export const QuoteTombstone = Schema.Struct({
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
})
const photoMarkerSchema = Schema.Struct({ type: Schema.Literal('photo') })

export type FxPost = typeof FxPost.Type
export type FxVideo = typeof videoSchema.Type
type FxVideoFormat = typeof videoFormatSchema.Type

export const ImageMediaType = Schema.Literals(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export interface TweetReference {
  readonly id: string
  readonly url: string
}

/** Why a video was skipped; the post keeps its text and gets a warning with this message. */
export class VideoUnavailable extends Schema.TaggedError<VideoUnavailable>()('VideoUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const allowedHosts = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'])
const statusPath = /^\/(?:i\/(?:web\/)?|[^/]+\/)?status\/(\d{1,25})(?:\/|$)/u
const decodeTrimmedUrl = Schema.decodeUnknownResult(trimmedUrlString)

const parseTweetUrl = (input: string): Effect.Effect<TweetReference, TweetContextFailed> => {
  const parsed = decodeTrimmedUrl(input)
  if (Result.isFailure(parsed)) return Effect.fail(TweetContextFailed.of('invalid-url'))
  const tweetUrl = new URL(parsed.success)
  if (tweetUrl.protocol !== 'https:' || !allowedHosts.has(tweetUrl.hostname) || tweetUrl.port !== '' || tweetUrl.username !== '' || tweetUrl.password !== '')
    return Effect.fail(TweetContextFailed.of('invalid-url'))
  const id = statusPath.exec(tweetUrl.pathname)?.[1]
  if (id === undefined) return Effect.fail(TweetContextFailed.of('invalid-url'))
  return Effect.succeed({ id, url: `https://x.com/i/status/${id}` })
}

const selectVideoFormat = (video: FxVideo): Effect.Effect<FxVideoFormat, VideoUnavailable> => {
  if (video.duration > TweetLimits.maxVideoDurationSeconds)
    return Effect.fail(
      new VideoUnavailable({
        message: 'Videos longer than 10 minutes are not sampled.',
        hint: 'Download the video and read a trimmed clip of it with animations.frames.',
      }),
    )
  const selected = video.formats
    .filter(format => format.container === 'mp4')
    .filter(format => format.bitrate === undefined || (format.bitrate * video.duration) / 8 <= TweetLimits.maxVideoBytes)
    .toSorted((left, right) => (right.bitrate ?? 0) - (left.bitrate ?? 0))[0]
  if (selected === undefined)
    return Effect.fail(
      new VideoUnavailable({
        message: 'No size-limited MP4 video variant is available for this post.',
        hint: 'Open the post in a browser to watch the video; only MP4 videos under 25 MB are sampled.',
      }),
    )
  return Effect.succeed(selected)
}

/** A URL on one trusted media host, with no port or credentials; anything else is refused before any request. */
const trustedMediaUrl = (rawUrl: string, hostname: string): URL | undefined => {
  const parsed = Result.try(() => new URL(rawUrl))
  if (Result.isFailure(parsed)) return undefined
  const url = parsed.success
  if (url.protocol !== 'https:' || url.hostname !== hostname || url.port !== '' || url.username !== '' || url.password !== '') return undefined
  return url
}

export type MediaItem =
  | { readonly kind: 'photo'; readonly photo: typeof photoSchema.Type }
  | { readonly kind: 'video'; readonly video: FxVideo }
  | { readonly kind: 'unsupported' }

const decodeVideo = Schema.decodeUnknownResult(videoSchema)
const decodePhoto = Schema.decodeUnknownResult(photoSchema)
const isPhotoMarker = Schema.is(photoMarkerSchema)

const postMedia = (post: FxPost): ReadonlyArray<MediaItem> => {
  const media = post.media
  if (media === undefined || media === null) return []
  const entries =
    media.all !== undefined && media.all.length > 0
      ? media.all.map(entry => ({ entry, collection: 'all' }))
      : [...(media.photos ?? []).map(entry => ({ entry, collection: 'photos' })), ...(media.videos ?? []).map(entry => ({ entry, collection: 'videos' }))]
  return entries.map((item): MediaItem => {
    const video = decodeVideo(item.entry)
    if (Result.isSuccess(video)) return { kind: 'video', video: video.success }
    const photo = decodePhoto(item.entry)
    if (Result.isSuccess(photo) && (item.collection === 'photos' || (item.collection === 'all' && isPhotoMarker(item.entry))))
      return { kind: 'photo', photo: photo.success }
    return { kind: 'unsupported' }
  })
}

const limitedText = (text: string): string => {
  if (text.length <= TweetLimits.maxTweetTextCharacters) return text
  return `${text.slice(0, TweetLimits.maxTweetTextCharacters)}\n[post text truncated]`
}

interface ScanFrame {
  readonly index: number
  readonly pixels: Uint8Array
  readonly sharpness: number
  readonly change: number
}

const frameDifference = (left: Uint8Array, right: Uint8Array): number => {
  let total = 0
  for (let index = 0; index < left.length; index += 1) total += Math.abs((left[index] ?? 0) - (right[index] ?? 0))
  return total / Math.max(1, left.length)
}

const frameSharpness = (pixels: Uint8Array): number => {
  const edge = TweetLimits.videoScanEdge
  let total = 0
  let samples = 0
  for (let y = 1; y < TweetLimits.videoScanHeight - 1; y += 1) {
    for (let x = 1; x < edge - 1; x += 1) {
      const index = (y * edge + x) * 3
      for (let channel = 0; channel < 3; channel += 1) {
        const offset = index + channel
        const laplacian =
          4 * (pixels[offset] ?? 0) -
          (pixels[offset - 3] ?? 0) -
          (pixels[offset + 3] ?? 0) -
          (pixels[offset - edge * 3] ?? 0) -
          (pixels[offset + edge * 3] ?? 0)
        total += Math.abs(laplacian)
        samples += 1
      }
    }
  }
  return total / Math.max(1, samples)
}

/** Low-resolution rgb24 frames from the scan pass, each scored for sharpness and change from the previous one. */
const scanFrames = (bytes: Uint8Array): ReadonlyArray<ScanFrame> => {
  const pixelsPerFrame = TweetLimits.videoScanEdge * TweetLimits.videoScanHeight * 3
  const frameCount = Math.min(TweetLimits.maxScanCandidates, Math.floor(bytes.byteLength / pixelsPerFrame))
  const candidates: ScanFrame[] = []
  for (let index = 0; index < frameCount; index += 1) {
    const pixels = bytes.slice(index * pixelsPerFrame, (index + 1) * pixelsPerFrame)
    const previous = candidates[index - 1]
    candidates.push({ index, pixels, sharpness: frameSharpness(pixels), change: previous === undefined ? 255 : frameDifference(previous.pixels, pixels) })
  }
  return candidates
}

const selectInformativeFrames = (frames: ReadonlyArray<ScanFrame>, maxFrames: number): ReadonlyArray<ScanFrame> => {
  if (frames.length === 0 || maxFrames === 0) return []
  const selected: ScanFrame[] = []
  const addIfDistinct = (candidate: ScanFrame): void => {
    if (selected.length >= maxFrames) return
    if (selected.some(frame => frameDifference(frame.pixels, candidate.pixels) < 5)) return
    selected.push(candidate)
  }
  const binCount = Math.min(maxFrames, frames.length)
  const binOf = (bin: number) => {
    const start = Math.floor((bin / binCount) * frames.length)
    return frames.slice(start, Math.max(start + 1, Math.floor(((bin + 1) / binCount) * frames.length)))
  }
  for (let bin = 0; bin < binCount && selected.length < maxFrames; bin += 1) {
    const sceneChange = binOf(bin).toSorted((left, right) => right.change - left.change)[0]
    if (sceneChange === undefined || sceneChange.change < 24) continue
    const scene = frames.filter(frame => Math.abs(frame.index - sceneChange.index) <= 1).toSorted((left, right) => right.sharpness - left.sharpness)[0]
    if (scene !== undefined) addIfDistinct(scene)
  }
  for (let bin = 0; bin < binCount && selected.length < maxFrames; bin += 1) {
    for (const candidate of binOf(bin).toSorted((left, right) => right.sharpness - left.sharpness)) {
      const nearest = selected.reduce<ScanFrame | undefined>(
        (best, frame) => (best === undefined || Math.abs(frame.index - candidate.index) < Math.abs(best.index - candidate.index) ? frame : best),
        undefined,
      )
      if (nearest !== undefined && frameDifference(nearest.pixels, candidate.pixels) < 8) continue
      addIfDistinct(candidate)
      break
    }
  }
  return selected.toSorted((left, right) => left.index - right.index)
}

/** Pure parsing and selection for public X posts; no I/O. */
export class TweetModel {
  static readonly parseTweetUrl = parseTweetUrl
  static readonly selectVideoFormat = selectVideoFormat
  static readonly trustedMediaUrl = trustedMediaUrl
  static readonly postMedia = postMedia
  static readonly limitedText = limitedText
  static readonly scanFrames = scanFrames
  static readonly selectInformativeFrames = selectInformativeFrames
}
