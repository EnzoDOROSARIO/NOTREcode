import { Schema } from 'effect'

/**
 * The chat bridge's configuration (`plugins.builtin.chat-bridge.config`), schema-only so the runtime and the settings
 * registry read it without loading the plugin. The token is a `secret:` reference resolved server-side; the server and
 * channel ids are what Discord shows with Developer Mode on (right-click → Copy ID).
 */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[\w.-]+$/u, { message: 'a bot token is a secret reference such as secret:DISCORD_BOT_TOKEN, never the token itself' }),
)
const DiscordId = Schema.String.check(Schema.isPattern(/^\d{5,25}$/u, { message: 'a Discord id is its digits, copied with Developer Mode on' }))

export const ChatBridgeConfig = Schema.Struct({
  discordToken: Schema.optionalKey(
    SecretRef.annotate({
      description: 'The Discord bot token, as a secret reference: store it with `mao secrets set DISCORD_BOT_TOKEN`.',
      default: 'secret:DISCORD_BOT_TOKEN',
    }),
  ),
  discordGuild: Schema.optionalKey(DiscordId.annotate({ description: 'The Discord server (guild) id mirrors live in.' })),
  discordChannel: Schema.optionalKey(DiscordId.annotate({ description: 'The Discord text channel id each mirror opens its thread in.' })),
})
export type ChatBridgeConfig = typeof ChatBridgeConfig.Type

/** What `chatBridge.status` and `chatBridge.bind` say until both ids are set. */
export const unconfiguredHint =
  'Set the Discord server and channel: `mao config set chat-bridge.discordGuild <server id>` and `mao config set chat-bridge.discordChannel <channel id>`, then `mao secrets set DISCORD_BOT_TOKEN`.'
