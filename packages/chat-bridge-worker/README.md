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
      (`openssl rand -hex 32`); store the same value on mao-live with `mao secrets set --alias CHAT_BRIDGE_RELAY_TOKEN`
      (it prompts, masked) so slice 2 can reference it as `secret:CHAT_BRIDGE_RELAY_TOKEN`.
4. `pnpm --filter @maocode/chat-bridge-worker run deploy`. It prints the URL, e.g.
   `https://maocode-chat-bridge.<account>.workers.dev`.
5. Check it: `curl https://maocode-chat-bridge.<account>.workers.dev/health` → `{"ok":true}`, and
   `curl -H "Authorization: Bearer $RELAY_TOKEN" https://maocode-chat-bridge.<account>.workers.dev/relay/status` →
   `configured.botToken: true`, no places yet.
6. Developer Portal › Bot: keep **Message Content Intent** on (REST history returns empty `content` without it). The
   bot needs View Channel and Read Message History in every watched channel and thread.
7. Developer Portal › General Information › **Interactions Endpoint URL** =
   `https://maocode-chat-bridge.<account>.workers.dev/discord/interactions` → Save. Discord sends a signed PING; the
   Worker answers PONG or Discord refuses to save. From now on Discord sends interactions here instead of over the
   Gateway (it uses one or the other), so mao-live's Gateway no longer receives `/model`, `/effort`, `/profile` until it
   runs the relay listener (slice 2). Clearing the field rolls back.
8. Watch costs in the Cloudflare dashboard › Workers & Pages › maocode-chat-bridge › Metrics and the Durable Objects
   analytics: requests, duration (GB-s) and rows written per day against the table linked above.

Remove it with `pnpm --filter @maocode/chat-bridge-worker exec wrangler delete` (and clear the Interactions Endpoint URL).

Tuning: `POLL_ACTIVE_MS` (≥ 1000; 1000 is affordable on the $5 plan), `POLL_IDLE_MS`, `POLL_ACTIVE_WINDOW_MS`,
`POLL_MAX_PER_TICK` (≤ 45; Workers Free allows 50 subrequests per invocation) in `wrangler.jsonc`.

## Proof

1. `pnpm exec vitest run packages/chat-bridge-worker/test/schedule.test.ts` — cadence, cursor, ordering, rate limits.
2. `pnpm exec vitest run packages/chat-bridge-worker/test/interactions.test.ts` — real Ed25519, replay window, routing.
3. `pnpm exec vitest run packages/chat-bridge-worker/test/worker.system.test.ts` — the Worker in local workerd
   (wrangler) against a loopback Discord: polling, ack, signed interaction, replay refused, answer edits the reply,
   live push over the relay socket to `runRelaySession`.

Bundle (wrangler dry run, 2026-12-05): 1,057.66 KiB, 220.22 KiB gzip, against the 3 MB Free limit.

Not yet: slice 2 (chat-discord's `cloudflare` listener mode running `runRelay` on mao-live), a live deploy, measured
tick duration and per-channel bucket sizes.
