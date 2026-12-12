# Chat bridge: one lock, or several servers routed by the relay? (2026-12-07)

Owner, 2026-12-07: "do we really need a lock? can't multiple chat-bridges run, with messages redirected to one of the
available ones?" Asked as a neutral need (`ask-rephrased`), then a two-round council through the official CLIs,
read-only, answers verbatim below: Claude Opus 5.5 (Claude A account), GPT 6.2 Sol (Codex), DeepSeek 4.1 Flash (OpenCode
Go). Decision row: [plans/work/chat-bots.md](../../plans/work/chat-bots.md) ("Open questions and decisions log").

## What exists (main 74756e87)

1. Gateway transport: Discord sends every event to every Gateway session of one bot token, so two servers on one bot
   both answer. The lock is a message the bot writes (`plugins/chat-discord/src/guard.ts`), renewed every 30 s, free
   after 90 s; `notre chat-bridge takeover --confirm` moves it.
2. Relay transport: `packages/chat-bridge-worker` (deployed 2026-12-06) is one Durable Object per bot: it polls history,
   takes signed interactions, keeps an outbox and redelivers until acked. Servers dial `/relay/socket`. Today the object
   **broadcasts every event to every authenticated socket** (`object.ts` `#broadcast`), and the server side keeps the
   same Discord lock, so only one server consumes.
3. A mirrored Discord thread belongs to one notrecode thread, which lives in one server's home.
4. Replies, thread creation and history catch-up go from the server to Discord's REST API with the bot token.

## References (`replicate-best`; sources recalled, not re-fetched today)

| Element                                          | Best at it                                                       | What we do                    | Verdict                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------- |
| One owner per key, ownership with a generation   | Kafka consumer groups (partition → one consumer, generation id)  | one lock for the whole bot    | adopt per thread, skip group-wide rebalances                            |
| Delivered once, back after a timeout without ack | SQS visibility timeout, NATS JetStream ack wait                  | outbox redelivers until acked | keep                                                                    |
| Many sockets, each delivery to one of them       | Slack Socket Mode (up to 10 connections, one gets each envelope) | broadcast to all              | adopt for unbound work (new posts), sticky for bound threads            |
| One id, one place, one writer                    | Cloudflare Durable Objects                                       | one object per bot            | keep: it is the single point of order that makes a table of owners safe |
| Fixed key → owner map                            | Discord sharding (guild_id >> 22 % shards)                       | —                             | skip the fixed shard count; laptops come and go                         |
| Exactly-once sends to Discord                    | Discord `nonce` + `enforce_nonce` on Create Message              | servers post directly         | adopt when replies move behind the object                               |

## Council

Rounds: 2

| Seat               | Round 1  | Round 2 (our default) |
| ------------------ | -------- | --------------------- |
| Claude Opus 5.5    | no score | 7/10                  |
| GPT 6.2 Sol        | no score | 7/10                  |
| DeepSeek 4.1 Flash | no score | 7/10                  |

Agreed (all three, both rounds): no bot-wide lock in relay mode; the object keeps `thread → {server, epoch}`; a bound
thread's events go only to its owner; a new post in a listening channel goes to one eligible server; an offline owner's
events wait in the outbox with one status line, never an automatic move; the Gateway transport keeps its lock.

Changes to our default the seats asked for, ranked:

1. **The object's table is the source of truth**; a server's Hello only fills gaps, and a second server claiming a bound
   thread is refused and logged (Opus, Sol, Flash).
2. **A connection generation**: `host+home` collides when a deploy's successor connects before the old server leaves;
   the newest socket wins, acks from an older one are refused (Opus, Sol).
3. **Ack means durable receipt** on the server, and the server drops a repeated event id on every route, not only new
   posts (Opus, Sol).
4. **A new-post binding stays provisional until the chosen server acks**; without an ack it goes to the next one (Opus).
5. **Application pings with a deadline**, since a socket can look alive after a laptop sleeps (Opus, Sol).
6. **One status line per outage, edited to "resumed"**; an interaction token expires after 15 min, so a slash command
   whose owner stays offline is answered "not delivered" by the object itself (Opus).
7. **Rollout**: a protocol version in Hello; keep the lock until every server speaks the routed protocol (Opus).

Disagreement kept: Flash (and Sol, "now if one Discord I/O boundary is a requirement") want every Discord write to go
through the object with an epoch check and a `nonce`, because a stale owner can still post with the bot token. Opus
drops that for now: nothing moves a binding automatically, so a stale writer is rare. Recorded as the slice that must
land before any move or failover command exists.

## Decision

1. Answer to the owner: no, the relay transport does not need the lock. Several servers can stay connected: each
   mirrored thread goes to the server that owns it, new posts go to one available server. The Gateway transport keeps
   the lock, because Discord sends every Gateway event to every session.
2. Not built today: the change spans the Worker protocol, the object's storage and the server's listener, with a
   deployed Worker to migrate. That is larger than a small slice. The slices:
   1. R1: `Hello { serverId, generation, protocol, priority, threads, channels }`, plus an owner table in the object
      (`thread → server, epoch`), plus per-owner delivery instead of `#broadcast`. Tests run in workerd
      (`worker.system.test.ts`): two servers, each receives only its threads' events.
   2. R2: provisional binding of a new post to one eligible server (the channel's pinned server, else the highest
      priority), confirmed by its ack, then moved on to the next server after a timeout.
   3. R3: the server skips the Discord lock when `chat-bridge.transport` is `relay` and the object speaks the routed
      protocol. Until R1 to R3 are deployed, the lock stays.
   4. R4: offline owner. One status line per outage, edited when the owner is back; the object answers an interaction
      that expired.
   5. R5 (before any move command): replies go through the object with an epoch check and a Discord `nonce`.

## Round 1 prompt (neutral, no word of our design)

```text
Answer from knowledge only; do not run commands or edit files. Keep the answer under 450 words, numbered. Mark anything you are unsure of as (unsure).

Product need. A person talks to their AI coding agents through a Discord bot. A single cloud ingress (an edge actor, one per bot) does all Discord I/O: it polls channel and thread history, receives signed slash-command webhooks, keeps an outbox of events and redelivers each one until a backend acks it. Backend servers (the person's laptop, a home server, a VPS; same owner, same bot) dial out to the ingress over a WebSocket. Each Discord thread is mirrored to exactly one agent conversation, and a conversation lives on exactly one backend (its files, worktree and history are there). A new post in a "listening" channel starts a brand-new conversation on some backend. Backends come and go (laptop sleeps, restarts for deploys several times a day).

Today exactly one backend consumes everything via a lease; others wait in standby. The person asks: "do we really need a lock? can't multiple backends run, with messages redirected to one of the available ones?"

Questions:
1. Which 3-5 systems solved "many consumers, each message handled by exactly one, some messages sticky to one consumer" best (Discord sharding, Slack Socket Mode multiple connections, Kafka/NATS/SQS consumer groups, Cloudflare Durable Objects routing, Pusher/Ably presence, others)? What to copy, what to skip.
2. The routing design: which messages are sticky and to whom, which go to "any available", how a backend announces what it can take, how the ingress picks, how acks/redelivery and failover work, how to avoid two answers.
3. What happens to a sticky conversation whose backend is offline (queue, tell the user, move the conversation)?
4. One idea we would not think of.
5. Is a lock/lease still needed anywhere, and where?
```

### Round 1 — Claude Opus 5.5 (Claude A account)

OUGABOUGA

**SHOWCASE**

1. **Systems worth copying**
   1. **Kafka consumer groups.** Copy: ownership per key. A thread ID maps to one owner, and every owner change gets a generation number (epoch). Skip: rebalancing everything when one member joins. Laptops come and go too often for that.
   2. **SQS visibility timeout.** Copy: a delivered message is hidden while one consumer works on it. Without an ack it comes back after the timeout. Messages that keep failing go to a dead-letter queue (DLQ). This fits "any available" work.
   3. **Durable Objects.** Copy: one ID routes to one place, and that place holds the only writer. Here the ingress is already that single point of order.
   4. **Slack Socket Mode.** Copy: several WebSocket connections are allowed and each event goes to one of them. Skip: its random pick. It ignores stickiness.
   5. **Discord sharding.** Copy: a fixed mapping from key to owner. Skip: the shard count fixed at connect time.

2. **Routing design**
   1. **Sticky:** every event on a mapped thread, including slash commands run inside it. The owner is the backend in `threadId → {backendId, epoch}`, a table kept in the ingress.
   2. **Any available:** a new post in a listening channel, and slash commands not tied to a thread.
   3. **How a backend announces itself:** a `hello` message with `backendId`, a capability list (repos, worktrees, models), a capacity number and the conversations it holds. It then sends a heartbeat every N seconds.
   4. **How the ingress picks:** first filter backends whose capabilities match the channel, then favour a priority set by the person (home server before laptop), then the least loaded.
   5. **Ack and redelivery:** each delivery carries `{eventId, epoch}`. A backend acks only after the event is stored on its side. An ack with an old epoch is rejected. Backends skip event IDs they have already seen.
   6. **No double answers:** the ingress posts all replies to Discord. A reply is accepted only if its `{backendId, epoch}` matches the current owner. Fencing at that single write point is enough.

3. **Sticky conversation, backend offline**
   1. Queue the event in the outbox and post a status in the thread: "⏸ laptop offline, queued". Deploy restarts should not post this. Wait a short grace period (about 60 s) first.
   2. Never move the conversation automatically. Its worktree and history live on that machine.
   3. Offer an explicit `/move` or `/fork` command. It needs a git remote, or a handoff summary sent to the new backend. The epoch goes up on every move.
   4. Queued events expire after a time limit. Tell the user when they do instead of dropping them silently.

4. **Idea you might miss**
   1. Let the user choose the backend at the moment of creation: a mention like `@vps`, or per-channel defaults, so "any available" is never a guess. Also store the owner in the Discord thread itself (thread name tag, or a pinned message). If the ingress loses its state, it can rebuild the routing table by reading Discord. (unsure: whether pinned-message reads fit your polling budget)

5. **Lock or lease still needed?**
   1. No global consumer lock.
   2. Yes, a lease per conversation: the epoch-fenced ownership from 2.1. It has no TTL that expires by itself, so it is effectively permanent until someone moves it.
   3. Yes, per delivery: an in-flight lease, as in 1.2.
   4. Maybe: a per-backend session token, so a laptop waking from sleep with a stale socket cannot ack. Its epoch would be outdated anyway. (unsure: whether your WebSocket layer already handles that)

**FEEDBACK NEEDED**

1. Should a listening channel be allowed to target one backend only (for example a repo that exists only on the laptop)? If yes, capabilities need repo names, not just capacity.

### Round 1 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **What to copy.** Slack Socket Mode sends each delivery to one socket and expects an envelope ACK. Use its any-socket routing for new conversations. NATS JetStream pull consumers let workers take work when ready. Copy that capacity signal and pin retries to the assigned owner. Kafka assigns each partition to one consumer per group. Copy ordering by key and skip rebalance-driven moves. Cloudflare Durable Objects route by stable ID. Keep the durable owner directory in the bot’s existing actor.

2. **Routing and delivery.** Thread messages and conversation-targeted commands follow the stored backend ID. New listening-channel posts and create commands can go to any eligible backend. Each authenticated socket announces a stable backend ID, repo and runtime capabilities, and available slots. Use heartbeats to track availability. Pick a compatible backend with a free slot and atomically bind the source event to a conversation and owner before dispatch. Link the resulting Discord thread to that conversation. Defer slash commands at ingress.

   Retry unacked events on the same backend. ACK after inserting the event into a durable inbox keyed by event ID, or finding it already there. Resume that inbox in conversation order after restart. Deduplicate reply intents at ingress by stable reply ID. For Discord Create Message, reuse a stable `nonce` with `enforce_nonce`. If a send is still ambiguous after Discord’s deduplication window, hold it for reconciliation.

3. **Offline owner.** Queue events durably and update one Discord status message with the owner and backlog. Resume when that backend reconnects. Unassigned starts can still go elsewhere. Move a conversation only after stopping or fencing writes on the old owner and restoring its worktree, history, inbox and reply state. Offline recovery needs a checkpoint that covers acknowledged work. Current checkpoint support is (unsure).

4. **One idea.** Add `/fork` to start a fresh thread on a live backend from the Discord-visible transcript and any saved patch. Link to the fork point so the user can see what context carried over, even while the original backend is asleep.

5. **Where exclusivity lives.** Drop the bot-wide lease. Use an ingress transaction for assignment and handoff, and run one turn at a time per conversation. Validate the session and ownership generation on ACKs and replies. Heartbeat expiry marks a backend unavailable for placement. A short lease is useful only if placement involves a temporary slot reservation.

### Round 1 — DeepSeek 4.1 Flash (OpenCode Go)

1. Best patterns: **Kafka/NATS/SQS consumer groups** — copy partition-key stickiness, ack/visibility timeout, redelivery; skip broker ops if overkill. **Cloudflare Durable Objects** — copy one serialized coordinator per thread/conversation; skip vendor lock-in. **Discord sharding** — copy partition ownership (guild/thread → one connection); skip fixed shard complexity. **Slack Socket Mode** — copy outbound WebSockets from backends, no inbound ports; skip assuming multi-socket delivery is exactly-once (unsure). **Pusher/Ably presence** — copy heartbeats/presence for availability; skip pub/sub as source of truth.

2. Routing: **sticky** = all messages in an existing thread/conversation. **Any-available** = a new post in a listening channel that creates a new conversation. Ingress stores `thread_id -> {backend_id, conversation_id, epoch}`. Each backend announces on WS hello: id, capacity, allowed repos/channels, health; heartbeats update it. Ingress sends `event_id`; backend dedupes, persists/enqueues, then acks. Ingress outbox retries until ack/TTL. For sticky, route to mapped owner; for new, pick healthy eligible backend least-loaded/affinity, then persist mapping atomically. Avoid two answers with single-ingress assignment, backend `event_id` dedupe, per-conversation lease epoch/fencing; only current epoch may emit final. Use Discord message nonce/idempotency key if available (unsure exact semantics).

3. Offline sticky: keep messages queued in ingress; mark thread “agent offline/queued”; after a grace period tell the user. Do not auto-move to another backend. Failover only after lease expiry: fence old epoch, restore from durable checkpoint/event log on another backend, then resume. Without a checkpoint, keep queued or ask user to start a new conversation.

4. Idea: make the conversation an append-only log owned by ingress, with backends as stateless executors over content-addressed worktree snapshots. Handoff = replay log + git bundle, so laptop sleep becomes routine rather than exceptional.

5. Lock/lease: **yes**, but not one global consumer lock. Use a per-conversation single-writer lease with fencing epoch. Also a per-bot ingress leadership/outbox lease if ingress is HA. New-conversation assignment needs only atomic ingress state, not a backend-held lock.

## Round 2 prompt (our default; each seat also got its own round-1 answer)

```text
OUR DEFAULT (topic: several backends behind one chat ingress).
Drop the bot-wide lease for the ingress transport (keep it only for the legacy mode where a backend holds the Discord Gateway itself, because Discord fans every event to every Gateway session).
1. On connect a backend sends Hello {backendId = host+home, priority, mirrored threads it owns, listening channels it accepts}. Heartbeat = the socket.
2. The ingress keeps thread -> {backendId, epoch}. Events of a mirrored thread (messages, in-thread slash commands) go only to that owner; redelivered until that owner acks.
3. A new post in a listening channel goes to one eligible backend (the channel's pinned backend if set, else the highest-priority connected one); the ingress records the binding before dispatch, the event id is the idempotency key.
4. Owner offline: the event stays queued; after 60 s grace one status line in the thread ("waiting for <machine>"); no automatic move. A later explicit "move/fork to another machine" command is out of scope now.
5. Backends still post replies with the bot token themselves; replies carry the epoch, and a backend whose binding moved stops posting (it learns on reconnect).
Slices: S1 ingress routing table + Hello announce + per-owner delivery; S2 backend skips the lease in ingress mode; S3 offline status line; S4 per-channel pinned backend setting.

Answer: 1. What would you change in our default (ranked)? 2. What in your own round-1 answer do you now drop, and why? 3. Anything in our default that is wrong or risky? 4. Score our default /10.
```

### Round 2 — Claude Opus 5.5 (Claude A account)

OUGABOUGA

**SHOWCASE**

1. **What to change (ranked)**
   1. Make a new-post binding provisional until the backend acks. Today the binding is recorded before dispatch. If the backend drops before acking, the thread stays bound to a machine that never created the conversation. Without an ack, rebind it to the next eligible backend.
   2. Make the ingress table the source of truth. A thread list sent in Hello only fills gaps. If a second backend claims a thread that is already bound, reject the claim and log it.
   3. Give each connection a generation number. `backendId = host+home` collides when a deploy restart overlaps with the old process. The newest socket wins, the old one is closed, and acks from old generations are rejected.
   4. Slash commands: Discord interaction tokens expire after 15 minutes. If the owner is offline longer, answer the queued command with a "not delivered" message from the ingress itself rather than leaving it hanging.
   5. Backends drop duplicate event ids on every route, not only new posts. A lost ack causes a redelivery and then a second answer.
   6. Send app-level pings with a timeout. "The socket is the heartbeat" misses half-open TCP after laptop sleep.
   7. Rollout: put a protocol version in Hello. Keep the lease until every backend speaks the new protocol. If S1 ships without S2, two backends both consume.

2. **What I drop from round 1**
   1. Capability and capacity lists and least-loaded picking. One owner and a few machines don't need it; priority plus a pinned backend is enough.
   2. Making the ingress post all replies. That is a bigger rewrite, and without automatic moves a stale writer is rare.
   3. The DLQ, the visibility lease for "any available" work, and storing the owner in pinned messages. The ingress storage already survives.
   4. `/move` now. Your choice to leave it out is right.

3. **Wrong or risky**
   1. The epoch on replies does nothing yet. Nothing moves bindings and nothing checks the epoch. Either drop it until moves exist, or have the backend check it on reconnect. Don't claim it as fencing.
   2. The 60 s status line has to post once per outage and update when the backend is back ("resumed"). Otherwise flapping spams the thread.
   3. Threads with no binding (from before the migration, or after their owner disappeared) have no route. Define one: Hello claims them, else hold them and post a status line.
   4. Your carve-out for the legacy Gateway lease is correct.

4. Score: 7/10. The core is right; the gaps are in the edge cases of binding and connection identity.

**FEEDBACK NEEDED**

1. When no backend is connected, should a new post wait for the first one to connect, or wait specifically for the channel's pinned backend?

### Round 2 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **Changes, ranked**

   1. **Make ACK mean durable receipt.** ACK after inserting the event into a persistent inbox keyed by event ID, or finding it already there. Resume pending work after restart with one active turn per conversation. Retry a start on its recorded owner even if the ACK was lost.
   2. **Make ingress authoritative for ownership.** Replace `host+home` with a persisted backend ID bound to its credentials. Import existing bindings once, flag conflicting Hello claims, and accept ACKs only from the current socket session.
   3. **Deduplicate replies at send time.** Persist a stable ID per logical reply before sending. For Discord Create Message, reuse a stable `nonce` with `enforce_nonce`. Hold ambiguous sends for reconciliation after the deduplication window expires.
   4. **Give liveness a deadline.** Socket presence can survive a dead connection. Use heartbeat expiry, queue starts for offline pins, break priority ties by backend ID, and post one waiting notice per thread per outage.

2. **What I’d drop from round 1.** Channel eligibility and priority replace pull scheduling, slot reservations, and the reservation lease. Defer checkpoint/restore, handoff, and `/fork` until movement is in scope.

3. **What’s risky.** Discord accepts a valid bot token regardless of your epoch. A stale owner can post before reconnecting, and a fixed owner can double-send after crashing just after a successful POST. Direct replies can work for fixed ownership with durable deduplication. Put the token and epoch-checked sends at ingress before enabling moves, or now if the single Discord I/O boundary is a requirement. Keep the legacy lease for overlapping Gateway consumers and drain legacy delivery before switching the bot to ingress dispatch.

4. Score: 7/10

### Round 2 — DeepSeek 4.1 Flash (OpenCode Go)

1. Ranked changes:

1) **Make all Discord writes go through the ingress.** Backends should send replies/candidates to ingress with `event_id`, `epoch`, and a Discord nonce; ingress validates the current binding and posts. Letting backends post directly contradicts “single cloud ingress,” weakens fencing, and risks duplicate/out-of-order replies on move/reconnect.
2) **Push explicit revocation, not learn-on-reconnect.** On binding change, ingress sends `revoke`; ingress rejects all old-epoch outbound. A stale backend must not be able to answer until it reconnects.
3) **Persist routing table, mappings, epochs, and outbox.** `Hello` ownership alone cannot rebuild after ingress restart. Reconcile on backend reconnect and keep per-event ack/dedupe.
4) **Improve new-conversation selection.** “Highest-priority connected” can hot-spot one backend. Use eligible + capacity/load + channel pin, with atomic reservation/ack/timeout.
5) **Make offline status informative but not noisy.** One line after 60s is fine; include queued count/age. Keep no auto-move for now; add explicit move/fork later.

2. Drop from my round-1: the **backend-held per-conversation lease** as a separate lock in ingress mode. Your ingress binding + epoch is the single-writer authority. Also drop “only current epoch may emit final” if enforced by backend; enforce it at ingress instead. Keep per-conversation fencing for legacy Gateway mode; keep an ingress leadership/outbox lease only if ingress is HA.

3. Wrong/risky in default: **backends posting replies directly is the big one**—duplicate answers, ordering, rate limits, token exposure, and unenforceable epoch. Revocation only on reconnect is too weak. Routing/outbox persistence is unstated. Priority-only assignment risks hotspots. `event_id` dedupes backend handling, not necessarily Discord sends; use nonce/idempotent ingress send.

Score: 7/10
