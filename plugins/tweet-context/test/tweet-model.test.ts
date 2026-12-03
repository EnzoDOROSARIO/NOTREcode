import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TweetModel } from '../src/tweet-model.ts'

describe('tweet URL parsing', () => {
  it.effect('normalizes status links and drops tracking parameters', () =>
    Effect.gen(function* () {
      expect(yield* TweetModel.parseTweetUrl(' https://x.com/preetsuthar17/status/2111694212857266430?ref=share#video ')).toEqual({
        id: '2111694212857266430',
        url: 'https://x.com/i/status/2111694212857266430',
      })
      expect((yield* TweetModel.parseTweetUrl('https://mobile.twitter.com/i/web/status/42')).id).toBe('42')
    }),
  )

  it.effect.each([
    'http://x.com/user/status/123',
    'https://x.com.evil.example/user/status/123',
    'https://example.com/user/status/123',
    'https://x.com/user/likes/123',
    'https://user:pass@x.com/user/status/123',
    'https://x.com:8443/user/status/123',
  ])('rejects unsupported URL %s', url =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(TweetModel.parseTweetUrl(url))
      expect(error.reason).toBe('invalid-url')
      expect(error.hint).toContain('https://x.com/<user>/status/<id>')
    }),
  )
})

describe('tweet video variant selection', () => {
  it.effect('chooses the highest-bitrate MP4 under the bounded download size', () =>
    Effect.gen(function* () {
      const video = {
        duration: 30,
        formats: [
          { url: 'https://video.twimg.com/clip/playlist.m3u8', container: 'm3u8' },
          { url: 'https://video.twimg.com/clip/320.mp4', container: 'mp4', bitrate: 632_000, codec: 'h264' },
          { url: 'https://video.twimg.com/clip/720.mp4', container: 'mp4', bitrate: 2_176_000, codec: 'h264' },
          { url: 'https://video.twimg.com/clip/1080.mp4', container: 'mp4', bitrate: 10_368_000, codec: 'h264' },
        ],
      }
      expect((yield* TweetModel.selectVideoFormat(video)).url).toBe('https://video.twimg.com/clip/720.mp4')
    }),
  )

  it.effect('rejects posts without a size-limited MP4 variant, and videos over 10 minutes', () =>
    Effect.gen(function* () {
      const playlistOnly = yield* Effect.flip(
        TweetModel.selectVideoFormat({ duration: 30, formats: [{ url: 'https://video.twimg.com/clip/playlist.m3u8', container: 'm3u8' }] }),
      )
      expect(playlistOnly.message).toContain('No size-limited MP4 video variant')
      const long = yield* Effect.flip(TweetModel.selectVideoFormat({ duration: 601, formats: [] }))
      expect(long.message).toContain('longer than 10 minutes')
    }),
  )

  it('trusts only https URLs on the exact media host, with no port or credentials', () => {
    expect(TweetModel.trustedMediaUrl('https://pbs.twimg.com/media/a.jpg', 'pbs.twimg.com')?.href).toBe('https://pbs.twimg.com/media/a.jpg')
    for (const url of [
      'http://pbs.twimg.com/a.jpg',
      'https://pbs.twimg.com.evil.example/a.jpg',
      'https://pbs.twimg.com:444/a.jpg',
      'https://u@pbs.twimg.com/a.jpg',
      'not a url',
    ])
      expect(TweetModel.trustedMediaUrl(url, 'pbs.twimg.com')).toBeUndefined()
  })
})
