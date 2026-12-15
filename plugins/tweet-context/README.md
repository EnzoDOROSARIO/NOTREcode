# @notrecode/tweet-context

Two agent tools for visual references: `tweets.context` reads a public X post (text, photos, quoted post, same-author thread, content-aware video stills) and `animations.frames` reads the timing and key frames of a local video or GIF so an agent can rebuild the animation in code. Every image is stored with `artifacts.put` and listed in the result's `images`, so the artifacts plugin attaches it to the next model request for vision models.

A built-in, **off by default**: its two tools would sit in every agent's tool list, and `tweets.context` sends post ids to a third party. Turn it on with `notre plugins enable tweet-context`.

## Operations

| Operation           | Kind  | Exposed                     | Notes                                                                                                                                                                                                                                                  |
| ------------------- | ----- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tweets.context`    | query | tool, MCP, `notre`, palette | `url` (an x.com or twitter.com `/status/<id>` link), `maxFrames` 0–24 (default 12), `startSeconds`/`endSeconds` (0–600) → `{ post, quote?, quoteUnavailable?, threadPosts, threadWarning?, images, untrusted: true }`; fails with `TweetContextFailed` |
| `animations.frames` | query | tool, MCP, `notre`, palette | `path`, `maxFrames` 0–24 (default 12), `startSeconds`/`endSeconds` (at most 60 s apart) → `{ source, window, timeline, motions, frames, images, warnings, untrusted: true }`; fails with `AnimationFramesFailed`                                       |

`notre tweets context <url>` and `notre animations frames <path>` are generated from the exposures (text renders declared in `src/plugin.ts`). Posts and frames reference images by `uri`; `images` holds each `{ uri, mediaType, name, size }` once, at the top level, because the artifacts plugin looks for images at most three levels deep in a tool result.

### tweets.context

1. The numeric post id goes to FxEmbed's public API (`https://api.fxtwitter.com/2/thread/<id>`, 15 s, at most 4 MB, no redirects); no X credentials are used. FxEmbed is a third party, not affiliated with X.
2. Photos come from `pbs.twimg.com` (10 MB each), videos from `video.twimg.com` (the highest-bitrate MP4 variant under 25 MB, at most 10 minutes long). A media URL or a redirect that leaves its host is refused before any request.
3. At most 8 media items across the post, its quote and its follow-ups, within a shared 100 s budget; at most 12 same-author follow-ups (other authors are left out). A media failure becomes a warning on its post; the text always comes back.
4. Video: the MP4 is downloaded into a scoped temporary directory, scanned at about 2 FPS at 64×36 (at most 120 candidates), then distinct, sharp stills spread over the window are re-extracted at up to 960 px and stored as JPEG artifacts. The raw video is deleted when the call ends.

### animations.frames

1. ffmpeg reads the clip's size, duration and frame rate, scans the window at 128 px (no faster than 30 FPS, the source rate and 300 frames), finds still and moving stretches, then extracts the resting frame before and after each motion plus frames through it (one cycle for a loop).
2. Per motion: start, end, duration, the changed region as fractions of the frame, progress samples 0–1, the nearest CSS timing function (`linear`, `ease`, `ease-in`, `ease-out`, `ease-in-out`) when one fits within 0.1 RMS, or `repeatsEverySeconds` for a loop. A clip that does not report its length is read up to 300 scan frames and a warning gives the `startSeconds` to continue from.
3. Paths: the person at this machine (a local process, or the owner over a transport) reads any file, relative paths from the workspace; agents and restricted remote callers read inside the workspace only (`workspace.root`). Files over 100 MB are refused with a trim command.

Every ffmpeg pass runs through `effect/process` with no stdin, one thread, the `file` protocol only, a 16-megapixel and 128 MB allocation budget, capped output and a 30 s deadline. Post text, metadata and frames are untrusted content: results carry `untrusted: true`.

## Configuration

`plugins.builtin.tweet-context.config`:

| Field    | Default      | Meaning                                                                                                                         |
| -------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `ffmpeg` | `["ffmpeg"]` | The command that runs ffmpeg, with leading arguments: an absolute path, or `["comma", "ffmpeg"]` to run it from nixpkgs on Nix. |

Without ffmpeg, `tweets.context` still returns the post with a warning, and `animations.frames` fails with `reason: 'ffmpeg-missing'`; both name `brew install ffmpeg`, `apt install ffmpeg` and `notre config set tweet-context.ffmpeg '["comma","ffmpeg"]'`. The config is decoded at plugin setup: a change applies on the next reload.

## Observability

Spans: `tweet context fetch` (posts and image counts), `tweet context fetch post` / `download photo` / `download video` (client spans naming the host, status and body size), `tweet context sample video`, `tweet context sample frames`, `tweet context store images`, `animation frames sample` (frame and motion counts), and `ffmpeg probe` / `ffmpeg scan` / `ffmpeg sample` per process with its exit code. No URLs, paths or payloads.

## Provenance

Ported from `@dshfiles/tweet-context` 0.1.0 (`~/dev/dshfiles/plugins/@dshfiles/tweet-context`, MIT, by the same author). The pure logic is carried over: URL parsing, media decoding, video variant choice and frame selection (`src/tweet-model.ts`), probe parsing, motion analysis, CSS timing fit and key-frame selection (`src/animation-model.ts`), the bounded ffmpeg runner and both pipelines, and their tests.

Deltas:

1. The two DSH tools (`tweet_context`, `animation_frames`) are the operations `tweets.context` and `animations.frames`, exposed on every channel; tool names derive from the ids.
2. The DSH attachment store becomes `artifacts.put` (tagged with the caller's thread, expiring with the artifacts retention); results list `images` instead of rendering DSH content blocks.
3. Errors on the wire are `TweetContextFailed` and `AnimationFramesFailed` with `reason`, `message` and `hint`; per-media failures stay warnings, as upstream.
4. Relative animation paths resolve from the workspace (`workspace.root`) instead of the DSH thread folder; agents are confined to it.
5. The ffmpeg command is configurable (`ffmpeg`), so Nix users can run it through `comma`.

Not ported: the Backlog import API (`backlog-api.ts`), which fed DSH Backlog items ([plans/31](../../plans/31-deferred.md#plugins)).

## Tests

1. `test/tweets.test.ts`: the plugin in a real kernel with the artifacts plugin, against a local HTTP server standing in for FxEmbed and the X media hosts; the recorded FxEmbed answer for post 2111694212857266430 (`test/fixtures/`), photos, quotes, follow-ups, host and redirect refusals, limits and typed failures.
2. `test/tweet-model.test.ts`, `test/animation-model.test.ts`: the pure logic, ported.
3. `test/ffmpeg.system.test.ts` (real ffmpeg): an MP4 slide, a GIF, staggered motions, a loop, refusals with hints, a missing ffmpeg, and the recorded post's video sampled into JPEG artifacts.
4. CLI recordings: [tweet-context.txt](../../plugins/tweet-context/artifacts/tweet-context.txt) (live FxEmbed), [animations-frames.txt](../../plugins/tweet-context/artifacts/animations-frames.txt).
