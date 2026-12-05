---
readme: plugins/chat-bridge/README.md
---

The chat bridge mirrors one maocode thread into one Discord thread: the thread's messages are posted there, and what people write there comes back into the thread as a message from the `chat-bridge` bot. A reply from Discord never starts a turn: running the agent, approving and steering stay with the owner, in maocode. Off by default, because when on it holds a resident Discord Gateway connection under the installation's bot token.

## Use cases

1. **Follow a thread from Discord**: `mao bridge bind --thread <id> --remote` opens a public thread in the configured channel; the owner's messages and the agent's answers appear there as they are posted.
2. **Answer from Discord**: a person replies in that Discord thread; the reply lands in the maocode thread as `<name> (Discord): <text>`, and the owner decides whether to run the agent on it.
3. **Stop mirroring**: `mao bridge unbind --thread <id> --confirm --remote` stops both directions; the Discord thread keeps its history.
4. **Check the connection**: `mao bridge status --remote` says whether the bot is connected and, when not, the one repair (store the token, switch on the Message Content intent, invite the bot).

## Key settings

1. `chat-bridge.discordGuild`, `chat-bridge.discordChannel`: the Discord server and the text channel mirrors open in (quoted, `'"<id>"'`).
2. `chat-bridge.discordToken`: the bot token as a secret reference (default `secret:DISCORD_BOT_TOKEN`; store it with `mao secrets set DISCORD_BOT_TOKEN`).
3. `chat-bridge.enabled`: load the plugin at all (default off).
