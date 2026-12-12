import { TweetContextConfig } from './config.ts'

/**
 * The `tweet-context` built-in entry, as data (see `@notrecode/drop/builtin`): the runtime builds the registry entry from
 * it, so this module imports no runtime code. Off by default: its two tools would sit in every agent's tool list, and
 * `tweets.context` sends post ids to a third party (FxEmbed). `notre plugins enable tweet-context` turns it on.
 */
export const tweetContextBuiltin = {
  id: 'tweet-context',
  description:
    'tweets.context (a public X post with its photos, quote, same-author thread and sampled video frames, through FxEmbed) and animations.frames (the timing and key frames of a local video or GIF), with images stored as artifacts for vision models. Needs ffmpeg for video.',
  enabledByDefault: false,
  config: TweetContextConfig,
  manifest: {
    tags: ['integrations', 'experimental'] as const,
    area: 'general' as const,
    name: 'Tweet context',
    requires: { plugins: ['artifacts'] },
    capabilities: { operations: ['tweets.*', 'animations.*'], permissions: ['net', 'process', 'fs'] as const, access: { net: true } },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: TweetContextConfig) => {
    const { tweetContextPlugin } = await import('./plugin.ts')
    return [tweetContextPlugin({ config })]
  },
}
