import { Schema } from 'effect'

/** `plugins.builtin.tweet-context.config`. */
export const TweetContextConfig = Schema.Struct({
  ffmpeg: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)).annotate({
    description:
      'The command that runs ffmpeg, with any leading arguments: ["ffmpeg"] (default, from PATH), an absolute path, or ["comma", "ffmpeg"] to run it from nixpkgs.',
  }),
})
export type TweetContextConfig = typeof TweetContextConfig.Type
