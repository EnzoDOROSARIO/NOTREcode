# @maocode/chat-bridge-worker — the Discord bridge on a Cloudflare Durable Object

The chat bridge's Discord side without a Gateway socket ([decision and cost table](../../plans/work/chat-bots.md#cloudflare-polling-cadence-and-cost)):

1. **Slash commands and buttons** arrive as Discord's signed HTTP interactions. The Worker checks the Ed25519 signature
   and a 5-minute replay window before anything wakes; the object acknowledges privately inside Discord's 3 s, queues the
   command for the server, keeps the interaction token to itself and edits the reply when the server answers.
   Autocomplete is answered from the choices the server last published.
2. **Plain messages** are read by an alarm: one alarm per bot reads every due place's history after its cursor. A place
   with activity in the last 5 minutes is read every 2 s; each empty read after that doubles the delay up to 60 s. Idle places share one
   one-minute grid and are read early when an alarm fires anyway, so ten idle channels cost one alarm a minute. A 429
   or an empty bucket reschedules the place, never sleeps.
3. **The owner's maocode server dials out** to the object: a hibernatable WebSocket (`/relay/socket`, first frame
   `Hello` with the relay token) pushes each event as the alarm queues it; `GET /relay/events` + `POST /relay` is the
   HTTP pull for hosts that cannot hold a socket. Events are acked after the server handled them and replayed otherwise.

The events are the chat-bridge contracts' own shapes (`ChatInbound`, `ChatCommand`), so `RelayClient.run` (`@maocode/chat-discord/relay`) feeds
the same handlers the Gateway listener feeds.

## Layout

```
src/worker.ts        Worker entry: /health, /discord/interactions (signature gate), /relay/* (bearer gate) → the object
src/object.ts        ChatBridgeObject: SQLite places/outbox/interactions, alarm poller, relay socket and HTTP routes
src/schedule.ts      adaptive cadence, cursor and ordering (pure)
src/interactions.ts  signature + replay window, interaction routing (pure)
src/discord.ts       history read with rate-limit headers, interaction answers
wrangler.jsonc       the deployable config (no secrets)
```

The relay protocol (`@maocode/chat-discord/relay-wire`) and the server side that dials the object
(`@maocode/chat-discord/relay`) live in chat-discord: the Worker already depends on it, and the server's listener is
chat-discord's.

## Deploy (the owner)

Nothing here has been deployed. From the repository root, on a machine logged in to Cloudflare:

1. `pnpm --filter @maocode/chat-bridge-worker exec wrangler login` (once; a Workers Free account is enough).
2. Put the application id in `packages/chat-bridge-worker/wrangler.jsonc` → `vars.DISCORD_APPLICATION_ID`
   (Discord Developer Portal › your app › General Information › Application ID).
3. Store the three secrets; each command prompts for the value, nothing lands in a file:
   1. `pnpm --filter @maocode/chat-bridge-worker exec wrangler secret put DISCORD_BOT_TOKEN` — the bot token mao-live
      already uses (Developer Portal › Bot › Reset Token if you do not have it).
   2. `pnpm --filter @maocode/chat-bridge-worker exec wrangler secret put DISCORD_PUBLIC_KEY` — General Information ›
      Public Key.
   3. `pnpm --filter @maocode/chat-bridge-worker exec wrangler secret put RELAY_TOKEN` — a new random value
      (`openssl rand -hex 32`); store the same value on mao-live with `mao secrets set CHAT_BRIDGE_RELAY_TOKEN`
      (it prompts, masked); `chat-bridge.relayToken` reads it as `secret:CHAT_BRIDGE_RELAY_TOKEN`.
4. `pnpm --filter @maocode/chat-bridge-worker run deploy`. It prints the URL, e.g.
   `https://maocode-chat-bridge.<account>.workers.dev`.
5. Check it: `curl https://maocode-chat-bridge.<account>.workers.dev/health` → `{"ok":true}`, and
   `curl -H "Authorization: Bearer $RELAY_TOKEN" https://maocode-chat-bridge.<account>.workers.dev/relay/status` →
   `configured.botToken: true`, no places yet.
6. Developer Portal › Bot: keep **Message Content Intent** on (REST history returns empty `content` without it). The
   bot needs View Channel and Read Message History in every watched channel and thread.
7. Switch mao-live to the relay ([below](#switch-mao-live-to-the-relay-the-owner)) before you set the Interactions
   Endpoint URL: once it is set, Discord stops sending `/model`, `/effort` and `/profile` over the Gateway.
8. Watch costs in the Cloudflare dashboard › Workers & Pages › maocode-chat-bridge › Metrics and the Durable Objects
   analytics: requests, duration (GB-s) and rows written per day against the table linked above.

Remove it with `pnpm --filter @maocode/chat-bridge-worker exec wrangler delete` (and clear the Interactions Endpoint URL).

## Switch mao-live to the relay (the owner)

`chat-bridge.transport` picks how a maocode server hears Discord: `gateway` (default) holds Discord's Gateway itself,
`relay` dials out to this Worker. Posting, thread creation, history catch-up and the single-listener lock still use
Discord's REST API from mao-live with `secret:DISCORD_BOT_TOKEN`, so keep that token there. On mao-live:

1. `mao secrets set CHAT_BRIDGE_RELAY_TOKEN` — paste the Worker's `RELAY_TOKEN` (skip if done in step 3 above).
2. `mao config set chat-bridge.relayUrl https://maocode-chat-bridge.<account>.workers.dev`
3. `mao config set chat-bridge.transport relay`, then restart `mao serve`.
4. `mao chat-bridge status` → `discord: ready`. `curl -H "Authorization: Bearer $RELAY_TOKEN" <worker>/relay/status`
   → `servers: 1`, and `places` lists the configured channel, every mirrored thread and every added channel.
5. Developer Portal › General Information › **Interactions Endpoint URL** =
   `https://maocode-chat-bridge.<account>.workers.dev/discord/interactions` → Save (Discord sends a signed PING; the
   Worker answers PONG or Discord refuses to save). Commands sent between steps 3 and 5 reach nobody: Discord still sent
   them over the Gateway nobody holds.
6. Reply in a mirrored thread: the message reaches maocode within about 2 s while the thread is active (60 s after a
   long silence); `/model` answers at once.

What changes: only one server consumes the relay, through the same lock message as the Gateway listener (a second
server, in either transport, reports `standby` and `mao chat-bridge takeover` moves it). The server dials
`wss://<worker>/relay/socket`; when that socket cannot get through (a proxy refusing WebSockets) it pulls
`GET /relay/events` every 2 s and tries the socket again every 5 minutes. Each event is acked only after maocode handled
it, so a restart replays what was not. A wrong relay token stops the listener with `refused` and the repair in
`mao chat-bridge status`. A mirror removed while the server runs is still read until the next reconnect or new mirror.

Roll back: `mao config set chat-bridge.transport gateway`, restart `mao serve`, then clear the Interactions Endpoint URL.

Tuning: `POLL_ACTIVE_MS` (≥ 1000; 1000 is affordable on the $5 plan), `POLL_IDLE_MS`, `POLL_ACTIVE_WINDOW_MS`,
`POLL_MAX_PER_TICK` (≤ 45; Workers Free allows 50 subrequests per invocation) in `wrangler.jsonc`.

## Proof

1. `pnpm exec vitest run packages/chat-bridge-worker/test/schedule.test.ts` — cadence, cursor, ordering, rate limits.
2. `pnpm exec vitest run packages/chat-bridge-worker/test/interactions.test.ts` — real Ed25519, replay window, routing.
3. `pnpm exec vitest run packages/chat-bridge-worker/test/worker.system.test.ts` — the Worker in local workerd
   (wrangler) against a loopback Discord: polling, ack, signed interaction, replay refused, answer edits the reply; then
   chat-discord's adapter with `relay` set takes the lock, receives the unacked command and a live message over the
   socket and acks both, a second server stays in standby with one socket open, and a server whose socket cannot get
   through reads by HTTP pull.
4. `pnpm exec vitest run plugins/chat-discord/test/relay.test.ts` — the relay listener against an in-memory socket:
   watch list, ack after the handler, answers, touch after a post, re-watch after a new mirror, standby never dials,
   refused token.

Bundle (wrangler dry run, 2026-12-05): 1,057.66 KiB, 220.22 KiB gzip, against the 3 MB Free limit.

Not yet: a live deploy, measured tick duration and per-channel bucket sizes, Discord buttons over the relay (answered
"not handled").
