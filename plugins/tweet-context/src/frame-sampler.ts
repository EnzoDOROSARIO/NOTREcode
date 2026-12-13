import { Effect, FileSystem, Path, Schema } from 'effect'
import { TweetLimits } from './contracts.ts'
import { boundedInputArgs, ffmpegMissingHint, type RunFfmpeg } from './ffmpeg.ts'
import { TweetModel } from './tweet-model.ts'

/**
 * Content-aware stills from a local MP4: a low-resolution scan, a frame selection, then one bounded extraction pass.
 * Ported from `@dshfiles/tweet-context` 0.1.0 `src/frame-sampler.ts` (MIT).
 */

const FRAME_EDGE_PIXELS = 960
const SCAN_OUTPUT_LIMIT = TweetLimits.videoScanEdge * TweetLimits.videoScanHeight * 3 * TweetLimits.maxScanCandidates + 1_000
const isFrameName = Schema.is(Schema.String.check(Schema.isPattern(/^frame-\d{2}\.jpg$/u)))

const samplingProblems = {
  'invalid-window': 'Video sampling start must be before its end and within the video.',
  'ffmpeg-missing': `ffmpeg could not be started, so video frames were skipped. ${ffmpegMissingHint}`,
  'scan-failed': 'ffmpeg could not scan this X video.',
  'decode-failed': 'ffmpeg could not decode this X video.',
  'no-frames': 'ffmpeg did not produce any video frames.',
  'frames-unreadable': 'The sampled video frames could not be read.',
} as const

const samplingHints = {
  'invalid-window': 'Pass startSeconds before endSeconds, both inside the video; leave both out to sample the first 60 seconds.',
  'ffmpeg-missing': ffmpegMissingHint,
  'scan-failed': 'Retry; if it persists, open the post in a browser to watch the video.',
  'decode-failed': 'Retry; if it persists, open the post in a browser to watch the video.',
  'no-frames': 'Check startSeconds/endSeconds against the video duration, then retry.',
  'frames-unreadable': 'Retry; if it persists, check free space in the temporary folder.',
} satisfies Record<keyof typeof samplingProblems, string>

export class FrameSamplingFailed extends Schema.TaggedError<FrameSamplingFailed>()('FrameSamplingFailed', {
  reason: Schema.Literals(['invalid-window', 'ffmpeg-missing', 'scan-failed', 'decode-failed', 'no-frames', 'frames-unreadable']),
  hint: Schema.String,
}) {
  static readonly of = (reason: keyof typeof samplingProblems) => new FrameSamplingFailed({ reason, hint: samplingHints[reason] })

  override get message(): string {
    return samplingProblems[this.reason]
  }
}

export interface SampledFrame {
  readonly atSeconds: number
  readonly data: Uint8Array
}

export interface SampleRequest {
  readonly videoPath: string
  readonly frameDirectory: string
  readonly durationSeconds: number
  readonly maxFrames?: number | undefined
  readonly startSeconds?: number | undefined
  readonly endSeconds?: number | undefined
}

const windowFilter = (window: { readonly windowSeconds: number; readonly scanFps: number }) =>
  `trim=duration=${String(window.windowSeconds)},setpts=PTS-STARTPTS,fps=${String(window.scanFps)}:eof_action=pass`

export const makeFrameSampler = Effect.fn('tweet context make frame sampler')(function* (runFfmpeg: RunFfmpeg) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  /** A missing binary keeps its own reason; every other failed run is the pass's failure. */
  const ffmpeg = (input: { readonly args: ReadonlyArray<string>; readonly maxOutputBytes: number; readonly failure: 'scan-failed' | 'decode-failed' }) =>
    runFfmpeg(input).pipe(
      Effect.map(result => result.stdout),
      Effect.mapError(cause => FrameSamplingFailed.of(cause.reason === 'missing' ? 'ffmpeg-missing' : input.failure)),
    )

  const scan = (input: { readonly videoPath: string; readonly startSeconds: number; readonly windowSeconds: number; readonly scanFps: number }) =>
    ffmpeg({
      args: [
        ...boundedInputArgs({ inputPath: input.videoPath, startSeconds: input.startSeconds }),
        '-t',
        String(input.windowSeconds),
        '-vf',
        `${windowFilter(input)},scale=${String(TweetLimits.videoScanEdge)}:${String(TweetLimits.videoScanHeight)}:force_original_aspect_ratio=decrease,pad=${String(TweetLimits.videoScanEdge)}:${String(TweetLimits.videoScanHeight)}:(ow-iw)/2:(oh-ih)/2,format=rgb24`,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ],
      maxOutputBytes: SCAN_OUTPUT_LIMIT,
      failure: 'scan-failed',
    }).pipe(
      Effect.withSpan('ffmpeg scan', {
        kind: 'client',
        attributes: { 'process.executable.name': 'ffmpeg', 'tweet_context.candidate_limit': TweetLimits.maxScanCandidates },
      }),
    )

  const extract = (input: {
    readonly videoPath: string
    readonly outputPattern: string
    readonly startSeconds: number
    readonly windowSeconds: number
    readonly scanFps: number
    readonly frameIndexes: ReadonlyArray<number>
  }) => {
    const select = input.frameIndexes.map(index => `eq(n\\,${String(index)})`).join('+')
    return ffmpeg({
      args: [
        ...boundedInputArgs({ inputPath: input.videoPath, startSeconds: input.startSeconds }),
        '-t',
        String(input.windowSeconds),
        '-vf',
        `${windowFilter(input)},select='${select}',scale=${String(FRAME_EDGE_PIXELS)}:${String(FRAME_EDGE_PIXELS)}:force_original_aspect_ratio=decrease,setsar=1`,
        '-fps_mode',
        'passthrough',
        '-frames:v',
        String(input.frameIndexes.length),
        '-q:v',
        '3',
        '-y',
        input.outputPattern,
      ],
      maxOutputBytes: 1_000_000,
      failure: 'decode-failed',
    }).pipe(
      Effect.withSpan('ffmpeg sample', {
        kind: 'client',
        attributes: { 'process.executable.name': 'ffmpeg', 'tweet_context.frames': input.frameIndexes.length },
      }),
    )
  }

  const readFrames = Effect.fnUntraced(function* (frameDirectory: string) {
    const names = (yield* fs.readDirectory(frameDirectory)).filter(isFrameName).toSorted()
    return yield* Effect.forEach(names, name => fs.readFile(path.join(frameDirectory, name)))
  })

  return Effect.fn('tweet context sample frames')(function* (request: SampleRequest) {
    const maxFrames = Math.min(TweetLimits.maxVideoFrames, Math.max(0, Math.floor(request.maxFrames ?? TweetLimits.defaultVideoFrames)))
    if (maxFrames === 0) return []
    const startSeconds = request.startSeconds ?? 0
    const endSeconds = Math.min(
      request.endSeconds ?? Math.min(request.durationSeconds, startSeconds + TweetLimits.maxVideoWindowSeconds),
      request.durationSeconds,
    )
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || startSeconds >= endSeconds)
      return yield* FrameSamplingFailed.of('invalid-window')
    const windowSeconds = endSeconds - startSeconds
    const scanFps = Math.min(TweetLimits.videoScanFps, TweetLimits.maxScanCandidates / windowSeconds)
    const lowResolution = TweetModel.scanFrames(yield* scan({ videoPath: request.videoPath, startSeconds, windowSeconds, scanFps }))
    const selected = TweetModel.selectInformativeFrames(lowResolution, maxFrames)
    if (selected.length === 0) return yield* FrameSamplingFailed.of('no-frames')
    yield* extract({
      videoPath: request.videoPath,
      outputPattern: path.join(request.frameDirectory, 'frame-%02d.jpg'),
      startSeconds,
      windowSeconds,
      scanFps,
      frameIndexes: selected.map(frame => frame.index),
    })
    const frames = yield* readFrames(request.frameDirectory).pipe(Effect.mapError(() => FrameSamplingFailed.of('frames-unreadable')))
    if (frames.length === 0) return yield* FrameSamplingFailed.of('no-frames')
    yield* Effect.annotateCurrentSpan({ 'tweet_context.frames': frames.length })

    return frames.map((data, index): SampledFrame => ({
      atSeconds: Math.round((startSeconds + (selected[index]?.index ?? 0) / scanFps) * 1_000) / 1_000,
      data,
    }))
  })
})

export type FrameSampler = Effect.Success<ReturnType<typeof makeFrameSampler>>
