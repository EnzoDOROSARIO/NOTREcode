> Status (2026-11-27): **Landed with follow-ups**. A–D (registry, admin exposure, session history, CLI identity, web panel/chip): xqtolpsk, lplqynlx, lrqslqyp, tssqpykn, uvruuxov, mzylstsn, myzttomt; federation and MCP-over-HTTP follow-up not confirmed.

# Plan: see who uses this installation remotely (`server.clients`)

User (2026-11-26): "is there any way to know when someone is running mao stuff remotely? … can CachyOS see what mao
runs are ongoing etc in a UI?" Base: `main@origin` 6725efb2. Planner workspace: `agent-p-remote-vis` (read-only).

## 1. Goal and evidence

Nothing on main answers "who is connected to my server and what are they doing". Measured on main@origin:

1. `packages/transport/src/server.ts:326-475` `serveConnection` keeps per-connection state only in locals (`FiberMap`
   `running`, `gates`); the connection id is `c${++nextConnection}` (`:595`) or `relay:<device>:<client>`
   (`plugins/relay/src/host.ts:411`). No registry, no list, no event: closed scope = forgotten.
2. `Hello` (`protocol.ts:72`) carries `{ token, protocol }` only. A client cannot say cli/web/tui, name, host or user.
3. Remote unary CLI calls are **HTTP** `POST /invoke/<id>` (`apps/cli/src/remote.ts:61`, `server.ts:533` `serveHttp`), not
   a WebSocket: one call = one request, so a WS-only registry would miss most remote `mao` commands.
4. `presence` (`plugins/presence`) is per-thread watching leases, not per-server connections; `runs.list` has no
   "started by" field; `mao ops watch` streams any subscription; get-help writes its own JSONL audit, unrelated.
5. `HttpServerRequest.remoteAddress: Option<string>` exists (effect 4.1 `http/HttpServerRequest.ts:130`).

Design: the transport keeps an **in-memory `ConnectionRegistry`** (opt-in option, absent = today's code path); the
runtime creates one per server profile and hands it to the transport and to a new `server-clients` plugin, which
serves three `@admin` operations, persists **one row per session** (open/close, never per call), notifies the owner of
a never-seen remote client, and contributes a status-bar chip + panel.

## 2. Contracts (chunk B1 writes them; others import them)

`plugins/server-clients/src/contracts.ts` (Effect Schema; bound every string):

1. `ClientInfo` (self-reported, untrusted, shown as given): `kind: Literals(['cli','web','tui','mcp','worker','sdk','other'])`,
   `name?` ≤80, `version?` ≤40, `host?` ≤255, `user?` ≤80, `platform?` ≤40. **Lives in `packages/transport/src/protocol.ts`**
   (chunk A) because Hello carries it; the plugin re-exports it.
2. `InFlight`: `{ requestId, operation, kind: 'invoke'|'stream', thread: NullOr(String ≤200), since: Millis }`
   (`thread` = the input's top-level `thread` string if present, decoded with `decodeUnknownOption`; no other payload).
3. `ClientSession`: `{ id, transport: 'websocket'|'relay'|'http', participant: { id, kind, installation: NullOr },
   via: 'token'|'device'|'peer'` (relay → device, `installation` set → peer, else token)`, client: NullOr(ClientInfo),
   remoteAddress: NullOr(String), remote: Boolean` (address not loopback `127.*`, `::1`, `::ffff:127.*`; relay = true)`,
   openedAt, lastSeenAt, closedAt: NullOr, calls: Int, inFlight: Array(InFlight), self: Boolean }`.
4. Ops (all `@admin`, rule 11 — they reveal other participants, addresses, hosts and thread ids):
   1. `server.clients` query `{}` → `{ serving: Boolean, hint: NullOr(String), clients: Array(ClientSession),
      remote: Int, activeTurns: Int }`. `serving: false` + hint `"No server runs in this process; start it with mao
      serve, then run mao server clients --url <address>"` when no registry. `activeTurns` = in-flight entries whose
      operation is in `turnOperations = ['agent.run','runs.start','runs.resume']` (a named set, rule 3). `self` = the
      session holding an in-flight entry with the caller's `CurrentInvocation` correlation id.
   2. `server.activity` subscription `{}` → same output: first snapshot, then one per registry change, `Stream.throttle`
      to ≤4/s (configurable `activityThrottleMillis`, default 250). `onGenerationChange: 'restart'`.
   3. `server.history` query `{ limit?: 1..200 = 50, participant?: String }` → `{ sessions: Array(ClientSession without
      inFlight/self) }`, newest first, from the table.
5. Errors: `ServerClientsStorageFailure { message, hint }` (TaggedError) with a recovery hint.

## 3. Chunks

| Chunk | Executor | Depends on | Files (only these) |
| --- | --- | --- | --- |
| A transport registry + Hello client | 1 | — | `packages/transport/src/{connections.ts (new),protocol.ts,server.ts,client.ts,index.ts,server-entry.ts}`, `packages/transport/test/{connections.test.ts (new),protocol.test.ts}` |
| B1 exposure commit | 2 | — | `packages/runtime/src/exposure.ts`, `apps/cli/test/remote-coverage.test.ts` |
| B2 plugin + wiring | 2 | A, B1 | `plugins/server-clients/**` (new), `packages/runtime/src/{builtins.ts,profiles.ts,server.ts}`, `packages/runtime/package.json`, `plugins/relay/src/host.ts`, `pnpm-lock.yaml` (install only) |
| C clients identify | 3 | A | `apps/cli/src/remote.ts`, `packages/sdk/src/connection.ts`, `apps/cli/src/commands/tui.ts`, `apps/tui/src/main.ts`, `apps/web/src/web/kernel-client.ts`, `apps/cli/test/remote-client-info.test.ts` (new) |
| D web chip + panel | 1 | B2 | `plugins/server-clients/ui/{clients-chip.js,clients-panel.js}` (new), `plugins/server-clients/src/plugin.ts` (UI block only), `plugins/server-clients/test/ui.test.ts` (new), `apps/web/test/server-clients.system.test.ts` (new) |

A ∥ B1 ∥ (C after A). B2 after A+B1. D after B2. Lead integrates `plugins/server-clients/src/plugin.ts` (B2 then D).

### Chunk A — registry in the transport (executor 1)

1. `connections.ts` (browser-safe: `effect` only). `export interface ConnectionRegistry { open(info: OpenInfo): Handle;
   snapshot(): ReadonlyArray<SessionRecord>; touchHttp(info: OpenInfo & { key: string }): Handle; changes: Stream<void> }`,
   `Handle = { started(r: { requestId, operation, kind, input }): void; ended(requestId): void; close(): void }`.
   `makeConnectionRegistry({ httpIdleMillis = 60_000, maxSessions = 1024, clock = Clock })`: a `Map<id, record>`,
   `calls++` on `started`, `changes` from `PubSub.sliding<void>(1)` (bounded, a signal not a log), `lastSeenAt` from
   `Clock.currentTimeMillis`. `touchHttp` reuses the record keyed by `participant.id|remoteAddress|client.name`, drops
   HTTP records idle past `httpIdleMillis` lazily on `snapshot`/`touchHttp` (no timer — presence pattern). Over
   `maxSessions`: refuse to track (log once), never fail the connection. `subscribeOpened(listener)` /
   `subscribeClosed(listener)` (return an unsubscribe) hand each opened/closed record to B2, which persists it.
2. `protocol.ts:72`: `Hello` gets `client: Schema.optional(ClientInfo)`. Old servers ignore the extra key (Struct
   decoding ignores excess properties) — prove it in step 6.
3. `server.ts`: `TransportOptions.connections?: ConnectionRegistry` and the same option on `serveSocket` plus
   `remoteAddress?: string`, `transport?: 'websocket'|'relay'`. In `serveConnection`, after `Welcome` (`:391`):
   `const handle = options.connections?.open({...})` and `yield* Effect.addFinalizer(() => Effect.sync(() => handle?.close()))`.
   In `start` (`:439`) wrap each FiberMap effect: `Effect.sync(() => handle?.started(...))` before, `Effect.ensuring(
   Effect.sync(() => handle?.ended(frame.id)))` after. `makeTransportApp` passes `Option.getOrUndefined(request.remoteAddress)`.
   `serveHttp`: when `connections` set, decode header `x-maocode-client` (JSON, ≤1 KiB, `Schema.fromJsonString(ClientInfo)`,
   invalid → ignore), `touchHttp(...)`, then `started`/`ended` around `invoke`. **No change** when the option is absent
   (rule 6: no per-call cost for an installation that does not opt in; with it, cost = one Map set/delete).
4. `client.ts`: `ConnectOptions.client?: ClientInfo`; `:360` sends `{ _tag:'Hello', token, protocol: range, client }`.
5. Export `ConnectionRegistry`, `makeConnectionRegistry`, `ClientInfo` from `index.ts` and `server-entry.ts`.
6. Tests first (`connections.test.ts`, unit, `serveSocket` over an in-memory socket pair as `browser-safe` tests do;
   look at `transport.system.test.ts:64-160` for the hello/expose fixtures):
   1. a Hello with `client` → `snapshot()` has one record with that client, participant from the token (not the frame);
   2. an in-flight `test.hang` invoke appears in `inFlight`, disappears after `Cancel`; `calls === 1`;
   3. closing the socket removes the record and calls the closed listener once;
   4. no `connections` option → behaviour identical (existing suite green);
   5. HTTP: two `/invoke` calls with the same header = one record, `calls === 2`; after `TestClock.adjust(61s)` it is gone;
   6. `protocol.test.ts`: a Hello **with** `client` decodes under the old schema shape (`Schema.Struct({ _tag, token, protocol })`).
   Red first: write the tests before `connections.ts` exists (import error), then with `ended` not called (2 fails).
7. Done: `pnpm exec vitest run packages/transport/test/connections.test.ts packages/transport/test/protocol.test.ts
   packages/transport/test/browser-safe-server.test.ts packages/transport/test/no-node-imports.test.ts` all pass;
   `pnpm exec vitest run packages/transport` green. Commit `feat(transport): track connections and in-flight calls in an opt-in registry`.

### Chunk B1 — exposure (executor 2, own commit, rule 2)

1. `exposure.ts` `adminOperations` (after `'relay.status'`, `:262`): add `'server.clients'`, `'server.activity'`,
   `'server.history'` with the comment `// Who is connected, from which address and host, and which threads they touch: @admin (rule 11).`
2. `remote-coverage.test.ts` near `:114`: assert the three ids are in `exposureOf(['@default','@admin'])` and **not** in
   `exposureOf(['@default'])` nor `exposureOf(['@default','@ui'])`. Red first: run before step 1.
3. Done: `pnpm exec vitest run apps/cli/test/remote-coverage.test.ts`. Commit `feat(runtime): serve server.clients reads to @admin tokens only`.

### Chunk B2 — the `server-clients` plugin and wiring (executor 2)

1. Scaffold `plugins/server-clients` by copying the shape of `plugins/presence` (`package.json` name
   `@maocode/server-clients`, exports `.`, `./contracts`, `./settings`; deps `@maocode/kernel`, `@maocode/transport`,
   `@maocode/storage-sqlite`, `@maocode/mcp`, `@maocode/docklayout`, `effect`; `test/package.json` like presence's).
   `pnpm install --offline` (lockfile importer only). `settings.ts`: `historyDays` 1..365 = 30,
   `notifyNewRemoteClient` = true, `activityThrottleMillis` = 250, `httpIdleMillis` = 60000, `panel` = true.
2. `src/registry-service.ts`: `export class ServerConnections extends Context.Service<ServerConnections, ConnectionRegistry>()('maocode/ServerConnections')`.
3. `src/store.ts` (presence `store.ts` pattern, table created by first use): `server_client_sessions(id TEXT PK,
   transport, participant, participant_kind, installation, via, client_kind, client_name, client_version, host, os_user,
   remote_address, remote INT, opened_at, closed_at, calls)` + index `(participant, host)`. `insertOpened`, `markClosed`,
   `closeDangling(now)` (rows with `closed_at IS NULL` from a crashed server → `closed_at = now`), `history`, `seenBefore
   ({participant, host, excludeId})`, `prune(olderThan)` at most once per hour (Ref of last prune).
4. `src/plugin.ts`: setup decodes settings, `Effect.serviceOption(ServerConnections)`. **None** → impls answer
   `serving: false` with the hint, no table, no fiber. **Some** → `closeDangling` once, then `registry.subscribeOpened`/
   `subscribeClosed` (chunk A) → persist via a
   bounded `Queue.sliding(256)` drained by one scoped fiber. On an opened `remote` session with `notifyNewRemoteClient`
   and `!seenBefore`: `kernel.invokeEncoded('notifications.send', { participant: <owner id from RuntimeConfig participant>,
   title: 'New remote client', body: '<client.name ?? transport> on <host ?? address> as <participant>', source: { kind:
   'server', id: <session id> } })`; a failure (inbox off) logs debug, never fails. Exposures (`exposeTools`):
   `server.clients` cli `['server','clients']`, `server.history` cli `['server','history']`; `server.activity` is followed
   with `mao ops watch server.activity` (subscriptions are not tools; same as `presence.changed`).
5. Wiring: `profiles.ts` near `:321` `const connections = makeConnectionRegistry({ httpIdleMillis })` only when
   `profile === 'server'`; add `Layer.succeed(ServerConnections, connections)` to `services` (`:427`) in that case;
   pass `connections` to `module.startServer` (`:706`). `server.ts`: `StartServerOptions.connections?` → `makeTransportApp({ …, connections })`.
   `plugins/relay/src/host.ts:409`: `serveSocket({ …, connections: Option.getOrUndefined(yield* Effect.serviceOption(ServerConnections)),
   transport: 'relay', remoteAddress: \`relay:${device.id}\` })`. `builtins.ts`: entry after presence, `enabledByDefault: true`
   (cost: nothing outside the server profile; inside it, one Map + one row per session), manifest lists the 3 ops.
6. Tests first (`plugins/server-clients/test/server-clients.test.ts`, real kernel + real plugin + `makeConnectionRegistry`
   + sqlite memory, presence test harness pattern):
   1. without the service: `server.clients` → `serving: false`, hint mentions `mao serve`, no table created;
   2. open two fake sessions via the registry (one loopback cli, one remote web) → `remote === 1`, `clients.length === 2`;
      an in-flight `agent.run` with `thread: 't1'` → `activeTurns === 1`, `inFlight[0].thread === 't1'`;
   3. close one → `server.history` lists it with `closedAt` and `calls`; `server.activity` emitted a snapshot after open and after close;
   4. first remote open from `(alice, mac)` sends one inbox item (real inbox plugin), the second open sends none,
      `notifyNewRemoteClient: false` sends none;
   5. a row older than `historyDays` is pruned (TestClock);
   6. denial: through `serveSocket` with exposure `exposureOf(['@default','@ui'])` a call to `server.clients` fails
      `OperationDenied`; with `@admin` it answers.
   Red first: each test before its impl step; mutation check: drop the `remote` filter in the notify path → 4 fails.
7. Recorded CLI proof: `plugins/server-clients/artifacts/server-clients-session.txt` from a scratch `mao serve --port 0`
   + `mao server clients --url …` + `mao server history` (follow `verify-maocode` skill; no tokens printed).
8. README (`plugins/server-clients/README.md`, presence README shape): ops table, cost, authz, decision on the
   notification default (§4). Done: `pnpm exec vitest run --project unit plugins/server-clients`,
   `pnpm exec vitest run packages/runtime/test/server.system.test.ts plugins/relay`. Commit
   `feat(server-clients): list connected clients, their in-flight calls and session history`.

### Chunk C — clients say who they are (executor 3)

1. `remote.ts`: `ServerTarget` gets `client: ClientInfo` built once per command: `kind:'cli'`, `name:'mao'`,
   `version` from `apps/cli/src/version.ts`, `user` from `Config.string('USER')` ∨ `USERNAME` (Effect `Config`, no
   `process.env`), `host` from `ChildProcess` `uname -n` (1 s timeout, omitted on failure; spawned only on the remote
   path), `platform` from `Config` `OSTYPE` if set. HTTP: header `x-maocode-client` = `encodeJson(ClientInfo)`; WS:
   `sdk.remoteConnection(url, { token, client })`.
2. `packages/sdk/src/connection.ts:41`: forward `options.client` to `connectTransport`.
3. `commands/tui.ts:60`, `apps/tui/src/main.ts:36`: pass `client: { kind: 'tui', name: 'mao tui' }`.
4. `kernel-client.ts:20`: `client: { kind: 'web', name: 'maocode web', platform: navigator.platform.slice(0, 40) }`
   (no host/user: a browser does not know them; the address says where).
5. Test first `remote-client-info.test.ts`: a real transport app with a registry (chunk A) on `--port 0`; run the CLI's
   remote invoke helper → the registry record has `client.kind === 'cli'`, `name === 'mao'`, `user` = the env value;
   with `USER` unset and `uname` missing it still connects (fields omitted). Red: before step 1.
6. Done: `pnpm exec vitest run apps/cli/test/remote-client-info.test.ts packages/sdk`. Commit `feat(cli): identify remote clients in Hello and HTTP calls`.

### Chunk D — web chip and panel (executor 1)

Effect UI sequencing: plans/effect-ui chunk C is an **island bridge for apps/web-owned views**; plugin `Module` UIs stay
Foldkit v1 until that plan's phase 2 (plugin UI API v2). So D ships as plugin modules on the v1 API (same as
`plugins/presence/ui/watching.js`) and migrates with phase 2 — no `apps/web/src/web/**` edit, no wait on chunk C. If the
user wants an Effect UI island instead (question 2), D waits for effect-ui A+C to land and moves to an apps/web view.

1. `ui/clients-chip.js` in slot `statusbar.items`: calls `server.clients` then follows `server.activity`; renders
   `"<remote> remote · <activeTurns> running"` only when `remote > 0 || activeTurns > 0`; `OperationDenied` or
   `serving: false` → renders nothing (not an error in the status bar). 44 px target, opens the panel.
2. `ui/clients-panel.js` PanelKind `server-clients` ("Clients"): one row per session — who (participant, via badge),
   client (`name` + `host`, else address), since, in-flight ops with thread links; a "History" tab from `server.history`.
   Denied → message with recovery: `Add "@admin" to server.expose for this token, or run mao server clients on the server.`
   390 px: rows stack, no horizontal scroll. Two panel instances keep their own tab (rule 7).
3. Tests: `test/ui.test.ts` (docklayout registry, fake answers as presence `:404-445`): chip hidden at 0, shows
   `2 remote · 1 running`, hidden on denial; two panels, switching one to History leaves the other. System test:
   `apps/web/test/server-clients.system.test.ts` desktop + 390×844, screenshots `MAOCODE_SCREENSHOTS=1` into
   `plugins/server-clients/artifacts/`. Done: both files pass.

## 4. Decisions taken in this plan

1. Notification default **on**, narrowed to *never-seen (participant, host)* remote pairs: rare (once per new machine),
   spends no tokens, money or machine time, and is the one signal that catches a leaked token; "every connect" would be
   noise for the owner's own Mac. `notifyNewRemoteClient: false` turns it off.
2. Persistence per session (open + close rows), never per call; in-flight state is memory only.
3. Federation peers (HTTP mount, signed per request) and the MCP HTTP endpoint are **not** tracked in v1 (question 3).

## 5. Do not touch

`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/**`, `.agents/skills/**`, `AGENTS.md`, `PRINCIPLES.md`; files of the effect-ui
plan (`apps/web/src/web/effect-ui/**`, `apps/web/src/vite-config.ts`, `pnpm-workspace.yaml`); other chunks' files.

## 6. Done criteria (lead, after all chunks)

1. `pnpm exec vitest run packages/transport plugins/server-clients apps/cli/test/remote-coverage.test.ts apps/cli/test/remote-client-info.test.ts` → all pass.
2. `node --run typecheck` → 0 errors; `node --run lint` → no ratchet increase; `node --run fmt:check` clean; `node --run lint:unused` passes (new exports are imported).
3. Live: `mao serve --port 0` on one home, `mao server clients --url <addr>` from a second home → lists 2 sessions
   (the caller `self: true`), `client.kind: cli`, its `user`.

## 7. Traps

1. `node --run`, never `pnpm run`; args after `--`. Default test timeout 2 s: a timeout under load → rerun the file alone.
2. No `node:*` (hostname via `uname -n` ChildProcess, env via `Config`); `no-node-imports.test.ts` and
   `browser-safe-server.test.ts` guard `connections.ts`.
3. New workspace package → `pnpm install --offline` updates `pnpm-lock.yaml` importers; knip (`lint:unused`) fails on an
   exported-but-unused symbol: export only what another file imports.
4. `Hello.client` must stay optional: version-1 clients and old servers both keep working (test A6.6).
5. Never put a token or `secret:` value in a record, a log or the inbox body: participant id only.

## Lead decisions 2026-11-26 12:45

1. Host name from `uname -n`, spawned only on the remote path; no `node:os` exception.
2. Chunk D ships now as a Foldkit v1 plugin module (like presence's watching.js); it migrates with plugin modules in plans/30 phase 2.
3. Chunk F (federation peers + MCP over HTTP report to the registry after verifying each request) is in scope, after B2.
4. Notification default: on, for never-seen (participant, host) pairs only.
5. A generic `--watch` on generated query commands with a matching subscription: separate task after this plan.
