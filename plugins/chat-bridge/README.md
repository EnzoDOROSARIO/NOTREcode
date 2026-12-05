# chat-bridge

Mirror one maocode thread into one Discord thread, both ways. Off by default.

1. `bridge.bind { thread, name? }` opens a public thread in the configured channel and posts a header. From then on,
   every text message of the maocode thread (the owner's, the agent's answers) is posted there with mentions disabled,
   cut at Discord's 2,000 characters. Tool calls, reasoning and attachments are not posted.
2. What a person types in that Discord thread is added to the maocode thread as a `chat-bridge` bot message
   (`<name> (Discord): <text>` plus a `chat-bridge.inbound` extension part with the Discord ids). It never starts a turn:
   running the agent, approving and steering stay the owner's, in maocode. Bots, webhooks, system notices, other channels
   and other servers are dropped.
3. `bridge.unbind { thread, confirm: true }` stops both directions and posts a closing line; the Discord thread keeps its
   history. Without `confirm` it previews.
4. `bridge.status` names the connection state (`connecting`, `ready`, `refused`, `unconfigured`), the bot, the configured
   server and channel, and the repair when it is not ready. `bridge.bindings` lists the mirrors.
5. `bridge.serve` (internal) holds the Discord Gateway connection; `mao serve` runs it, so a one-shot CLI call never opens
   a second connection.

Each relayed message is claimed once in `chat_relays`, so a Gateway replay or a second observer relays it once.

The platform sits behind `ChatAdapter` (`src/contracts.ts`); [`@maocode/chat-discord`](../chat-discord) is the Discord one
(Gateway over `effect/socket`, REST over `effect/http`, intents: guilds, guild messages, message content). The pure
`identity`, `policy`, `budget` and `approvals` modules are the CB2/CB3 drafts for guest turns from chat
([plans/work/chat-bots.md](../../plans/work/chat-bots.md)); nothing loads them yet.

## Enable it

The bot needs View Channels, Send Messages, Send Messages in Threads, Create Public Threads and Read Message History on
the channel, and the Message Content intent switched on in the developer portal (Bot → Privileged Gateway Intents).

```sh
mao secrets set DISCORD_BOT_TOKEN                               # masked prompt; never a flag
mao plugins enable chat-bridge
mao config set chat-bridge.discordGuild '"<server id>"'         # quoted: a Discord id is a string, not a number
mao config set chat-bridge.discordChannel '"<channel id>"'
# restart `mao serve`: the Gateway listener starts with the server
mao bridge status --remote                                      # discord: ready as <bot>
mao bridge bind --thread <thread id> --name "<name>" --remote   # prints the Discord thread link
```

### On mao-live (cachyos)

The owner's live install (`mao serve :7351`, `~/fleet/mao-live`), on cachyos:

```sh
mao-live secrets set DISCORD_BOT_TOKEN
mao-live plugins enable chat-bridge
mao-live config set chat-bridge.discordGuild '"400055537120706571"'
mao-live config set chat-bridge.discordChannel '"1578827168488628244"'
# restart mao-live's `mao serve` so the listener starts, then:
mao-live bridge status --remote
mao-live bridge bind --thread <thread id> --remote
```

## Proof

1. `plugins/chat-bridge/test/bridge.test.ts`: bind once, owner message and agent answer mirrored in order, inbound added
   once with no turn and no echo, unbind preview and end; the listener opens only under `bridge.serve`.
2. `plugins/chat-discord/test/{gateway,rest,adapter}.test.ts`: identify intents, heartbeat, human-only filter, reconnect
   versus refused (4014 → portal repair), mentions disabled, 429 wait, 403 repair, no token in errors. In-memory Gateway
   and loopback REST, no network.
3. Live, 2026-12-05, scratch home and scripted model against the owner's server: [artifacts](artifacts/).
