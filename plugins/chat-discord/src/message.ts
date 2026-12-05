import { Schema } from 'effect'

export const DiscordMessagePayload = Schema.Struct({
  id: Schema.String,
  channel_id: Schema.String,
  guild_id: Schema.optionalKey(Schema.String),
  type: Schema.Int,
  content: Schema.String,
  webhook_id: Schema.optionalKey(Schema.String),
  author: Schema.Struct({
    id: Schema.String,
    username: Schema.String,
    global_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    bot: Schema.optionalKey(Schema.Boolean),
  }),
})

// Normal posts and replies are authored by people; system events and integrations cannot prompt.
export const isHumanMessage = (message: typeof DiscordMessagePayload.Type) =>
  message.author.bot !== true && message.webhook_id === undefined && (message.type === 0 || message.type === 19)
