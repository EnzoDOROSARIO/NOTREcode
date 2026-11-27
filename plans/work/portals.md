> Status (2026-11-27): **Landed with scope limits**. A–F (core, mux, relay, rights, wiring, web and TUI): qywwuszm, lqmlpsrv, pllwtkpu, klvqlxqm, trtosqvr, zssyyvry, nxpurlyv; browser panel proof exists, no separate G two-installation landing confirmed.

# Portals: open a thread owner's localhost dev server for everyone in the thread (plan, 2026-11-26)

Base `main@origin` `ff455c9a`. Planner workspace `agent-p-portals` (removed). Prototype: `.tmp/plans/portals-proto.patch`
(throwaway, never land: node:http, `any`, globals).

## 1. Goal and measured evidence

Goal (Amp Portals parity, no central server): from a thread, the owner (or the agent when asked) opens a portal on one
local port; every participant who may read the thread opens it in one click (web, `mao portals attach`, TUI) with HTTP +
WebSocket (Vite HMR), per-portal expiry, revoke and audit; nothing public unless explicitly opted in (deferred, §9).
Amp: portals are authenticated URLs to a port, "accessible to anyone with access to the thread", public only via
"Make Public For 1 h…7 d", runner portals shareable to the workspace, never public ([docs](https://ampcode.com/docs/orbs/portals),
[runner portals](https://ampcode.com/news/runner-portals), [runners](https://ampcode.com/docs/cli/runners)).

Measured (Apple arm64, load average 20–45 from other agents; target = real `apps/web` dev server, ~820 module requests):
1. Prototype = new relay `Resume { channel: 'portal' }` on main's E2E channel + host-side forwarder to 127.0.0.1:5391 +
   viewer loopback proxy. HTTP and WS both work; Vite's HMR socket (`?token=`) connects through it, no `allowedHosts`
   change (the forwarder sends upstream `Host: 127.0.0.1:<port>`).
2. curl, 6 runs each: `/` 1.4 KB direct 5–80 ms / relay 19–140 ms / iroh 12–125 ms; `/src/web/main.ts` 233 KB direct
   3–6 ms / relay 24–115 ms / **iroh 220–750 ms** (16 KiB records, one framed stream). 60/60 sequential + 40/40 at
   concurrency 8 OK over relay.
3. Chromium full page load, direct vs relay portal: 0.66–3.2 s vs 6.2–6.8 s (load 20) and 12–20 s (load 45). Relay
   per-exchange p50 143 ms vs upstream p50 7 ms (1470 exchanges, 21 channels). Iroh portal: load did not finish in 60 s
   (p50 292 ms, max 34 s per exchange).
4. HMR through relay portal: CSS edit visible after 5.6–9.0 s vs 0.6–1.3 s direct (this app full-reloads on base.css in
   both cases, so the number includes a reload).
5. **Blocking finding:** relay hub limits (`hub.ts` `defaultRelayLimits`: 200 msg/s, burst 400 per connection) close the
   *host's* relay socket with 4108 during one page load → every device and peer of the installation drops ("host
   disconnected"). Portals must pace host records and coalesce small responses into one record.
6. Iroh carrier caps a record at 65 535 B (`carrier-iroh/src/carrier.ts` `maxRecordBytes`); 64 KiB chunks fail there.
7. maocode's own dev UI is a two-port app (page loads its transport from `ws://127.0.0.1:<serverPort>` directly): a
   one-port portal cannot carry it for a remote viewer. Single-port Vite apps are the v1 target.

## 2. Design (DECIDED here unless in §9)

1. **Plugin `plugins/portals` (`@maocode/portals`), built-in, off by default** (it exposes a local server). It composes
   relay, members, processes; owns tables `portals`, `portal_events`. No kernel change.
2. **A portal** = `{ id: 'ptl_'+12 base32, thread, owner (participant id), port: Int 1024–65535, process: string|null,
   title, createdAt, expiresAt, closedAt }`. Target host is always `127.0.0.1`; never a caller-chosen host. Default TTL
   8 h, max 7 d. `open` probes the port (TCP connect on 127.0.0.1, 1 s) and refuses the runtime's own server/transport
   ports (`reservedPorts` option the runtime fills) → `PortalRefused { reason: 'not-listening'|'reserved'|'expired'|
   'closed'|'forbidden'|'members-off', hint }`.
3. **Operations** (one `exposeTools` declaration → tool, MCP, `mao portals …`, palette):
   | Op | Kind | Exposure | Members right on `thread` |
   | --- | --- | --- | --- |
   | `portals.open { thread, port? , process?, portName?, title?, ttlSeconds? }` | mutation, "runs only when the user asked" | `@ui` | `manage` |
   | `portals.list { thread }` | query | `@ui`, `@guest` | `read`; `port`/`process` only for `manage` holders |
   | `portals.close { id, confirm: true }` | mutation, destructive | `@ui` | `manage` |
   | `portals.audit { thread }` | query | `@admin` | `manage` |
   | `portals.ticket { id }` → `{ url }` (gateway, 60 s single use) | mutation | `@ui`, `@guest` | `read` |
   | `portals.link { id }` → `{ link }` (`mao-portal:` for installations) | query | `@ui` | `read` |
   | `portals.attach { link, port? }` stream → `Listening { url }`… | stream | `@admin` (local CLI) | viewer side |
   | `portals.connect { id }` → `{ port }` | query | none (Internal) | `read` — the one authz decision every carrier calls |
   `process` resolves through `processes.list` (`ports[portName]`); processes absent → `PortalRefused` hint
   `mao plugins enable processes` or pass `--port`.
4. **Authz** (fail closed): every carrier calls `portals.connect` *as the viewer participant* (device did, guest
   `guest:<invite>:<n>`, federated participant), so the members guard decides `read` on the portal's thread. Members
   off → only the local owner participant connects; anyone else `members-off`. Re-checked on every new channel and every
   gateway request; `close`/expiry publishes on a PubSub that ends open channels at once (copy relay `revoked` pattern).
5. **Carriers** (viewer → owner):
   1. Installations (team members, peers paired via `mao relay pair` / `devices.pair --peer`): `portals.attach` runs a
      loopback listener on `http://<id>.portal.localhost:<port>` (distinct origin per portal; Chromium/Firefox resolve
      `*.localhost`; it prints `127.0.0.1:<port>` too). Each browser connection maps to a *stream* on one multiplexed
      E2E channel `Resume { channel: 'portal', portal: id }`, dialed with `raceCarriers` (LAN/iroh first, relay after
      1.5 s) using the reach in the link. Iroh stays behind the relay head start until §9 q3 is measured green.
   2. Browsers (guests, owner on phone/tailnet): `mao serve` opens **one gateway listener per open portal** on the
      server host (port 0 → recorded). `portals.ticket` mints `/__mao_portal/enter?t=<ticket>` → sets
      `mao_portal_<id>` (HttpOnly, SameSite=Lax, Path=/) → 302 `/`. The gateway forwards in-process to 127.0.0.1:port
      (no tunnel: it runs on the owner's machine). Separate origin from the served UI, whose token lives in
      `localStorage` and is never readable by the portal app.
6. **Wire protocol** (`plugins/portals/src/wire.ts`, binary, no base64): record = `[u8 type][u32 stream][payload]`.
   Types: `Open` (JSON `{method, path, headers, upgrade, protocols}`), `Body`, `BodyEnd`, `Head` (JSON `{status,
   headers}`), `Data`, `End`, `Reset` (JSON `{reason}`), `WsText`, `WsBinary`, `WsClose` (JSON `{code, reason}`),
   `Window` (u32 credit). Payload ≤ 16 KiB on iroh, ≤ 256 KiB on relay (`maxPayload` per carrier). A response whose body
   fits in one payload is sent as `Head`+`Data`+`End` coalesced into one record (`HeadFull`). Streams ≤ 32 per channel;
   per-stream credit 1 MiB. Host pacer: one token bucket per installation for all portal records on the relay,
   `relayRecordsPerSecond` default 120, burst 240 (≤ 60 % of the hub default, so devices keep headroom).
7. **Isolation rules in the forwarder** (both carriers): strip hop-by-hop headers, `Host` → `127.0.0.1:<port>`,
   `accept-encoding: identity` upstream, drop every `mao_portal_*` cookie and `authorization` the gateway consumed,
   rewrite absolute `Location` on `127.0.0.1:<port>`/`localhost:<port>` to the portal origin, add `X-Forwarded-Host/
   Proto` and `X-Mao-Portal-Viewer: <participant kind>` (never an id). Set WS handlers *before* awaiting open (prototype
   bug: Vite's first `connected` frame was lost).
8. **Audit + observability**: `portal_events(portal, at, kind opened|closed|expired|connected|refused, participant,
   carrier lan|iroh-direct|iroh-relayed|relay|gateway, streams, bytesIn, bytesOut)`, newest 1000 per thread. Spans
   `portal open`, `portal close`, `portal channel serve` (ids, counts; never paths, headers or bodies).
9. **UI**: slot item on `thread.header.actions` ("Portals", badge = open count) opening panel kind `portals.panel`
   (`plugins/portals/ui/portals-panel.js`, two instances independent): rows with Open (ticket → `window.open`), Copy
   link, Close (manage only). TUI `/portals` in `apps/tui/src/app/slash.ts`. No edit to `main.ts`/`thread-view.ts`.

## 3. Chunks (executor → chunk). Every chunk: own done commands; `node --run`, not `pnpm run`; 2 s default test timeout.

### A — plugin core, store, ops (executor-1)
1. Scaffold `plugins/portals/{package.json,README.md,src/{contracts,store,plugin,index,settings}.ts,test/}` copying
   `plugins/share-links` shape (contracts + SQLite store + `exposeTools`). Contracts exactly as §2.3, errors
   `PortalRefused`, `PortalNotFound` (`Schema.TaggedError`, each with `hint`).
2. `open`: decode, resolve process port, probe with `effect/socket` `Socket.makeNet({ host: '127.0.0.1', port })`,
   refuse reserved, insert, event `opened`. `close`: requires `confirm: Schema.Literal(true)`; idempotent on closed.
   Expiry: `expiresAt <= Clock` reads as closed everywhere (no sweeper needed; `list` marks status `expired`).
3. `connect`: returns `{ port }` or fails `PortalRefused` (closed/expired/forbidden/members-off).
4. Tests `test/portals.test.ts` (in-process, real SQLite, a real listener via `NodeHttpServer` on port 0):
   open on a listening port ok; on a closed port → `not-listening` (fails before: no plugin); reserved → `reserved`;
   `TestClock` past `expiresAt` → `connect` refused `expired`; close without confirm → `InvalidInput`; second participant
   without members grant → `forbidden`; members plugin absent + non-owner → `members-off`; manage-less reader sees no
   `port` in `list`. Check: `pnpm exec vitest run plugins/portals/test/portals.test.ts` → all pass.

### B — wire + mux + forwarder (executor-2, parallel with A; files `plugins/portals/src/{wire,mux,forward}.ts` only)
1. `wire.ts`: encode/decode per §2.6 with Schema for JSON payloads; reject unknown type, stream 0, payload > `maxPayload`.
2. `mux.ts`: `serveMux({ duplex: { send, receive }, open: (req) => Effect<Response|Upgrade>, maxPayload, pacer })` and
   `clientMux({ duplex, maxPayload })` → `{ request(req): Effect<{ head, body: Stream<Uint8Array> }>, upgrade(req):
   Effect<WsDuplex> }`. Writers share one `Semaphore(1)`; per-stream `Queue.bounded`.
3. `forward.ts`: HTTP via `HttpClient` (`redirect` off), WS via `Socket.makeWebSocket` (effect/socket), rules §2.7.
4. Tests `test/mux.test.ts`: an in-memory duplex pair (two `Queue`s) + a real Effect HTTP server with an `/echo` WS:
   GET 300 KB body byte-equal; 20 concurrent GETs on one channel; WS text+binary echo; `Reset` on upstream refusal;
   `Location` rewrite; `mao_portal_x` cookie absent upstream; payload > max refused. Check:
   `pnpm exec vitest run plugins/portals/test/mux.test.ts` → pass.

### C — relay `portal` channel (executor-3, after B; files `plugins/relay/src/{channel,host,config,carrier}.ts`,
`plugins/relay/test/portal.system.test.ts`)
1. `channel.ts` `ClientAuth.Resume`: `channel: Schema.optional(Schema.Literals(['http','portal']))`, `portal:
   Schema.optional(Schema.String)`.
2. `config.ts`: `RelayPortals` registry service (copy `makeRelayCarriers` shape: `register(server)` scoped,
   `current`). `host.ts` before the `'http'` branch: `auth.channel === 'portal'` → no server → `Refused` hint `mao
   plugins enable portals`; else answer `Resumed` and run `server.serve({ portal, participant: device did, duplex })`
   raced with `revocation`. Runtime provides an empty registry (`packages/runtime/src/relay-builtin.ts`).
3. `hub.ts` untouched; the pacer lives in portals (B) — test proves no 4108.
4. Test (copy `peers.system.test.ts` setup): 300 GETs + a WS echo through a loopback relay, relay `connections`
   unchanged for the host (no 4108); unpaired device refused; revoked device's open channel closed; closed portal →
   `Refused`. Check: `pnpm exec vitest run --project system plugins/relay/test/portal.system.test.ts` → pass.

### D — exposure + members rights (lead or executor-1 after A; own commit, rule 2)
`packages/runtime/src/exposure.ts`: §2.3 groups (guest list gains `portals.list`, `portals.ticket`); members
`policy.ts` right map gains the eight ids with their rights (§2.3). Pin tests next to `guest-exposure.test.ts`
(`portals-exposure.test.ts`): `portals.connect` in no group, `portals.audit` only `@admin`, guest has exactly the two.

### E — gateway + attach + runtime wiring (executor-2, after A+B+C)
1. `plugins/portals/src/gateway.ts`: per open portal a listener via `makeNodeHttpServer` (packages/transport), ticket
   table (hashed, 60 s, single use), cookie §2.5.2, `HttpServerRequest.upgrade` for WS, calls `portals.connect` per
   request with the cookie's participant. `src/attach.ts`: `portals.attach` stream (listener on loopback, `clientMux`
   over `raceCarriers`). `packages/runtime/src/portals-builtin.ts` (copy `share-links-builtin.ts`), reserved ports.
2. Tests: gateway — no cookie → 401 page with hint; ticket reused → 401; guest of another thread → 403; app cookie set
   through gateway does not reach the served UI token. Check: `pnpm exec vitest run plugins/portals` → pass.

### F — UI + TUI (executor-4, after D)
Panel + slot item (§2.9, copy `plugins/server-clients/ui/clients-panel.js` and its `contributeUi`), `/portals` slash.
Two-panel independence test (AGENTS.md writing-plugins 7). Screenshots desktop + 390 px with `MAOCODE_SCREENSHOTS=1`.

### G — two-installation browser proof (executor-3, after E)
`acceptance/test/portals-two-installations.system.test.ts` (timeout 180 s, reason: CLI build + Vite + Chromium):
owner `mao serve` (relay, portals, members on) + fixture Vite app `acceptance/fixtures/portal-vite/` on port 0;
`mao portals open --thread … --port …`; viewer installation pairs (`mao relay pair`), `mao portals attach <link>`;
Chromium on the viewer URL sees the fixture text; edit fixture `main.js` → text changes with **no** `framenavigated`;
`mao portals close --confirm` → next request refused page. Second case: guest browser via `portals.ticket` on the
gateway. Record CLI output in `plugins/portals/artifacts/`.

## 4. Do not touch
`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`; team-space and
invite-collab chunk files (`plugins/team`, `plugins/invites`, `workspace-jj`); `plugins/relay/src/hub.ts`. Lead-owned
hunks: `packages/runtime/src/{exposure,builtins,profiles}.ts`, `plugins/members/src/policy.ts`, COMPARISON.md, plans/.

## 5. Done criteria (lead, once)
1. `pnpm exec vitest run plugins/portals plugins/relay packages/runtime/test/portals-exposure.test.ts` → pass.
2. `pnpm exec vitest run --project system plugins/relay/test/portal.system.test.ts acceptance/test/portals-two-installations.system.test.ts` → pass.
3. `node --run typecheck`, `node --run lint`, `node --run fmt:check` → 0 errors, ratchet unchanged.
4. `node plugins/portals/bench/page-load.ts` (port of `apps/web/portal-browser.tmp.ts` from the patch) prints direct vs
   relay vs iroh load and HMR ms; numbers go in the README.

## 6. Traps
1. Prototype bench files must live in a package that depends on what they import (`plugins/relay/bench`, not `poc/`);
   playwright resolves only from `apps/web` / `acceptance`.
2. Host relay socket dies on 4108 → every device drops: run C's 300-GET test, never trust curl alone.
3. Iroh 65 535 B record cap; base64 adds 33 %: keep the wire binary.
4. `fetch`/`HttpClient` decompress gzip but keep `content-encoding` → send `accept-encoding: identity` upstream.
5. Load average 20–45 here: timing claims only in `bench/`, never in tests; rerun a timeout alone.
6. `*.localhost` does not resolve in Safari/curl everywhere: always print the `127.0.0.1:<port>` form too.

## 7. Authz summary (rule 1/3/11)
Family gated together: `portals.{open,close,audit}` = manage; `portals.{list,ticket,link,connect}` = read; denial test
per op in A/D/E. `portals.list` leaves `@admin` deliberately: guests must see the portal of their thread; it is
filtered by the members guard and hides port/process from readers.

## 9. Questions (defaults used when unanswered)
1. Public links (Amp "Make Public For"): default **deferred**; later `portals.publish { id, until ≤ 7 d, confirm }`
   driving `cloudflared tunnel --url` / `tailscale funnel` through `processes.start`, `@admin`, approval-gated.
2. Who opens: default thread `manage` holders and the agent on their behalf; should `queue` steerers open too?
3. Iroh as first rung for portals: default **no** until stream-per-request over QUIC (not one framed stream) beats the
   relay in `bench/page-load.ts`; owner of that work: carrier-iroh follow-up.
4. Multi-port apps (backend + frontend): default one portal per port, the app's frontend proxy reaches the backend
   locally; a `PORTAL_URL`/services file like Amp's `.amp/services.yaml` is a follow-up.
5. Default TTL 8 h / max 7 d, and the relay pacer 120 rec/s: OK?

## Lead decisions 2026-11-26 18:20

1. Public links deferred (later `portals.publish`, ≤7 d, approval, cloudflared/tailscale funnel).
2. Opening a portal: `manage` holders and the agent acting for them; `queue` steerers can view, not open.
3. Relay first; iroh stays behind it until per-request QUIC streams beat the relay in the bench.
4. One portal per port in v1; an Amp-style services file is a follow-up chunk.
5. TTL 8 h (max 7 d), relay limiter 120 records/s: accepted.
6. Chunk C also fixes the general bug: a relay rate-limit hit must never close the owner's whole relay connection (4108) — throttle/queue instead; regression test without portals too.
7. Order: A ∥ B ∥ C when slots free, D (lead) after A, E after B+C, F after E, G last.
8. User 18:25: a portal's lifetime is extendable — `portals.extend {portal, ttl}` (manage right; exposed, so the agent can extend it for long sessions), bounded by a configurable `portals.maxTtl` (default 7 d); extending past it needs an approval.
9. C landed (main bf04d499): the hub paces instead of closing (hub.ts edit accepted under decision 6). Chunk E adds `Layer.effect(RelayPortals, makeRelayPortals)` next to RelayCarriers in packages/runtime/src/profiles.ts and registers the portal server in the portals built-in setup.
