> Status (2026-11-27): **Landed with scope limits**. A/A2 (sessions and route), served/bundled UI and plain HTTP proof, startup links: lqyoosqm, poxvsrwl, otrvksok, vwqovzkl, plnqylsn, xqouuksx; not every planned browser-switcher detail is confirmed.

# Plan: `mao serve` serves the web UI (login links, live remote threads, server switcher)

User (2026-11-26, after the CachyOS trial): "no way to just have the usual mao web view on the remote machine? … reuse
our web UI to see threads running locally that were initiated from a remote." Base `main@origin` 65d861bc
(planner workspace `agent-p-serve-web`, read/build only). Companion: `.tmp/plans/remote-visibility.md` (B1 landed as
ac20fd99; A, B2, C, D pending).

## 1. Goal and evidence

1. `mao serve` answers `GET /` with 404 JSON: `makeTransportApp` → `serveHttp` (`packages/transport/src/server.ts:533`)
   accepts only `POST /invoke/<id>`; runtime mounts are fixed prefixes (`/federation/`, `/hooks/`, `/artifacts/`,
   `/share/`, MCP) in `packages/runtime/src/profiles.ts:677,732`. The UI only exists under Vite (`apps/web/src/dev.ts`),
   which injects `maocode-ws`/`maocode-token` meta tags; `entry.ts:41` falls back to the relay when they are absent.
2. Web build: `node apps/web/src/build.ts` → 3.8 s, `apps/web/dist` = 2.0 MiB raw, 61 files (53 js, 1 css, 4 png, svg,
   manifest), 608 KiB as tar.gz.
3. Binary cost (`bun 1.4.2 build --compile --minify --bytecode`, darwin-arm64, same `mao.mjs`, assets as a lazy chunk):
   baseline 115,593,714 B; assets as UTF-8 strings +5.48 MiB (bytecode keeps strings twice); **assets as base64 of gzip
   -9 +1.62 MiB (+1.4 %)**, chunk 843 KB; download (gzip of binary) +1.24 MiB. `mao --version` 65.7 → 68.2 ms avg of 10
   (noise; the chunk is only imported when `/` is requested).
4. Auth today: exposure is server-wide (`server.expose`), credentials are `server.tokens` only (`runtime/src/server.ts:104`).
   No owner-on-loopback session exists; giving the browser a `server.tokens` value would hand out a long-lived secret.
   Templates to copy: `plugins/share-links` (hashed one-time tokens, a runtime mount that invokes an op as a service),
   `FederationMount` (`packages/runtime/src/federation-mount.ts`: a plugin hands an app to the server via a Ref).
5. Live list: `views/thread-list.ts:200` refreshes only on `agent.events` (`TurnFinished`/first `StepStarted`), so a remote
   `threads new` without a turn never appears until reload; `threads.watch` (Upserted/Removed) exists and is `@default`.

## 2. Design (decided here)

1. **New built-in plugin `web`** (`plugins/web-app`, package `@maocode/web-app`), on by default, costs nothing until a
   request hits `/` (assets load lazily) or a login is minted. It owns: browser sessions, login links, the static app
   route, and the server list. It **never widens exposure** (principle 11: the floor is not a plugin's call): the served
   UI needs `@ui` in `server.expose`; when missing, the login page and `web.login` output say
   `Add "@ui" to server.expose: mao config set server.expose '["@default","@ui"]'` (question 1).
2. **Login link, never the token in a URL.** `web.login` (mutation, `@admin`) mints a single-use 256-bit code (10 min,
   SHA-256 stored) and returns `{ link: "<origin>/#login=<code>", qr, expiresAt, warnings }`. The fragment never reaches a
   server log or `Referer`. The page strips it at once (`history.replaceState`), `POST /web/login {code}` (same-origin:
   `Origin` must equal `http(s)://<Host>`, else 403; DNS-rebinding safe), gets a **browser session** token
   (`mws_` + 43 base64url, SHA-256 stored, 30 d default, revocable) with `cache-control: no-store`, keeps it in
   `localStorage` (origin-scoped) and connects `ws(s)://<location.host>/`. The session runs as the participant who
   minted the login (owner in-process; the token's participant over `--remote-url`), with the server's exposure:
   no escalation. `mao serve` prints a fresh link at start when stdout is a TTY, else `web UI: <url> — sign in with
   mao web login`. No auto-login on loopback (any local process could read an injected token). Phone: scan `qr`.
3. **Sessions are credentials, not connections**: `web.sessions` (query) / `web.revoke {id, confirm: true}` (mutation),
   both `@admin`. The runtime asks the plugin's resolver after `server.tokens` misses; `Authenticated.recheck` re-reads
   the row, so a revoke cuts a live socket on its next call. `web.redeem` is in **no** exposure group: only the route
   calls it, as a service invocation (`share-links-mount.ts` pattern). Failed redeems bounded: 20/min per address → 429.
4. **Assets**: `plugins/web-app/src/embedded-assets.ts` exports `embeddedAssets: Record<path, base64-gzip> | null = null`;
   `apps/cli/build.ts` builds the web dist first and replaces that module through a rolldown `load` hook. Source runs
   (`node apps/cli/src/main.ts serve`) read `apps/web/dist` from disk; neither → `GET /` answers 503 HTML with
   `Build the web UI: node apps/web/src/build.ts`. Served with `content-encoding: gzip` when accepted (else
   `DecompressionStream`), `/assets/*` immutable cache, `index.html` `no-store` with `<meta name="maocode-served" content="1">`
   injected after `<head>`, CSP `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
   connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`, `referrer-policy: no-referrer`, `nosniff`. The page is
   always the server's own build: no client/server version skew.
5. **Remote threads, live and labelled**: thread list subscribes to `threads.watch` (any `Upserted`/`Removed` → `Refresh`)
   and each row shows `createdBy.id` when it differs from the viewer (the session's participant, returned by redeem).
   "From where" (client name/host) comes from remote-visibility: chunk F below adds `server.threadOrigins` there.
   Remote-visibility chunk D's chip/panel is a plugin module in `statusbar.items`, so it appears in the served UI with no
   extra work; its system test may run against this served mode.
6. **Reverse direction (Mac UI → CachyOS threads): navigate, don't multiplex.** Picked over federation: `mao share` is
   per-thread capability exchange between owners (ops `send,list,watch`, no runs, no settings) — the wrong grain for
   one person's two machines. Picked over an in-page multi-server client: every view assumes one `KernelClient`.
   Mechanism: config `plugins.builtin.web.config.servers: [{ name, url, token: "secret:ALIAS" }]`; `web.servers`
   (query, `@admin`, names+urls only) and `web.open {server}` (mutation, `@admin`): the Mac **server** calls
   `<url>/invoke/web.login` with the resolved secret and returns the remote's login link; the browser navigates there.
   The secret never reaches a browser; the link must have the configured origin and `http(s):` (else fail: a hostile
   remote could answer `javascript:`). CLI: `mao web open cachyos`; UI: Settings › Servers island (needs a main.ts hunk).

## 3. Contracts (chunk A writes `plugins/web-app/src/contracts.ts`; all strings bounded)

`WebSession { id, participant: { id, kind }, createdAt, lastSeenAt: NullOr, expiresAt, revokedAt: NullOr, userAgent:
NullOr ≤200, address: NullOr ≤100 }`. `WebFailure` TaggedError `{ message, hint }`. Ops:
1. `web.login` in `{ ttlSeconds?: 30..3600 = 600, sessionDays?: 1..365 = 30, origin?: http(s) URL }` out `{ link, qr,
   expiresAt, warnings: string[] }`. Origin = input ∨ `publicUrl` setting ∨ the bound address the runtime reported ∨
   `http://<server.host>:<server.port>`; a wildcard host (`0.0.0.0`, `::`) without the first two → `WebFailure` hint
   `Pass --origin http://<this machine's address>:<port>, or set plugins.builtin.web.config.publicUrl`.
2. `web.redeem` in `{ code ≤100, userAgent?, address? }` out `{ token, participant, expiresAt }`; unknown/used/expired
   code → `WebFailure` (one message for all three: no oracle).
3. `web.sessions` in `{ includeRevoked?: Boolean }` out `{ sessions: WebSession[] }`; `web.revoke` in `{ id, confirm:
   Literal(true) }` out `WebSession`; `web.servers` in `{}` out `{ servers: [{ name, url }] }`; `web.open` in
   `{ server ≤80 }` out `{ link, expiresAt }`. Settings (`src/settings.ts`): `publicUrl?`, `servers` (≤32, name 1..80,
   url http(s), token `secret:` ref), `loginTtlSeconds` 600, `sessionDays` 30.
CLI via one `exposeTools` (share-links `plugin.ts:77` shape): `mao web login|sessions|revoke|servers|open`; `web.redeem`
classified `Internal` with reason "pre-auth, the /web/login route calls it".

## 4. Chunks

| Chunk | Executor | After | Files (only these) |
| --- | --- | --- | --- |
| A sessions + logins | 1 | — | `plugins/web-app/{package.json,README.md,features.json}`, `plugins/web-app/src/{contracts,settings,store,plugin,resolver,index}.ts`, `plugins/web-app/test/{package.json,sessions.test.ts}`, `pnpm-lock.yaml` (install only) |
| A2 route + assets | 1 | A | `plugins/web-app/src/{route,assets-source,embedded-assets}.ts`, `plugins/web-app/test/route.test.ts` |
| B0 exposure | 2 | — | `packages/runtime/src/exposure.ts`, `apps/cli/test/remote-coverage.test.ts` |
| B runtime wiring | 2 | A2, B0, rv-B2 | `packages/runtime/src/{web-mount.ts (new),web-builtin.ts (new),server.ts,profiles.ts,builtins.ts}`, `packages/runtime/package.json`, `apps/cli/src/commands/serve.ts`, `packages/runtime/test/web-serve.test.ts` (new) |
| C binary embeds | 3 | A2 | `apps/cli/build.ts`, `apps/cli/test/build-web-assets.test.ts` (new) |
| D browser | 3 | B | `apps/web/src/web/{entry.ts,viewer.ts (new)}`, `apps/web/src/web/login/{login-page.ts,session.ts} (new)`, `apps/web/src/web/views/{thread-list.ts,thread-list-helpers.ts}`, `apps/web/test/{thread-list-helpers.test.ts,served-ui.system.test.ts (new)}` |
| E servers switcher | 1 | A, B | `plugins/web-app/src/{servers.ts (new),plugin.ts}`, `plugins/web-app/test/servers.test.ts`, `apps/web/src/web/views/{servers.ts,servers-body.ts,servers-component.ts} (new)`, `apps/web/test/servers.system.test.ts` |
| F thread origins | 2 | rv-A, rv-B2, rv-C | `plugins/server-clients/src/{origins.ts (new),plugin.ts,contracts.ts}`, its tests; `views/thread-list.ts` row label (lead integrates with D) |

`rv-*` = remote-visibility chunks. B and rv-B2 both edit `runtime/src/{server.ts,profiles.ts,builtins.ts}`: independent
hunks, B starts from main after rv-B2 lands, or the lead integrates.

### Chunk A — sessions and logins (executor 1)
1. Scaffold `plugins/web-app` by copying `plugins/share-links` (package.json: deps `@maocode/kernel`, `@maocode/mcp`,
   `@maocode/storage-sqlite`, `effect`, `uqr` 0.1.3 exact; exports `.`, `./contracts`, `./settings`). `pnpm install
   --offline`. Check: `node -e "import('@maocode/web-app/contracts')"` from repo root resolves.
2. `store.ts` (share-links `store.ts` pattern, tables on first use): `web_logins(code_hash PK, participant TEXT,
   session_days INT, created_at, expires_at, used_at)` and `web_sessions(id PK, token_hash UNIQUE, participant TEXT,
   created_at, last_seen_at, expires_at, revoked_at, user_agent, address)`. Redeem = one `UPDATE web_logins SET used_at=?
   WHERE code_hash=? AND used_at IS NULL AND expires_at>?` and use the changed-row count (single use under races).
   Prune used/expired logins on each mint (bounded).
3. `plugin.ts`: impls for login/redeem/sessions/revoke; participant from `CurrentInvocation` (never from input); QR via
   `uqr` `renderUnicodeCompact(link, { ecc: 'M', border: 2 })` (relay `qr.ts` settings). `resolver.ts`: `export const
   webCredentials = (store) => (token) => Effect<Option<Authenticated>>`: hash, look up, refuse revoked/expired (None),
   `recheck` re-reads the row, `lastSeenAt` written at most once per 60 s per session.
4. Tests first, `test/sessions.test.ts` (real kernel + sqlite memory, `TestClock`):
   1. login as `alice` → redeem → `participant.id === 'alice'`; the code cannot be redeemed twice; after 601 s it fails;
   2. resolver: session token → `Some(alice)`; after `web.revoke` → `None` and `recheck` fails; after `sessionDays` → `None`;
   3. the store holds no raw code or token (`SELECT` every column, assert neither string appears);
   4. 21st failed redeem from one address within 60 s → `WebFailure` with `429`-style hint; another address still works.
   Red first: before step 3 (impl missing). Mutation check: drop `used_at IS NULL` → 1 fails.
5. Done: `pnpm exec vitest run plugins/web-app/test/sessions.test.ts`. Commit `feat(web-app): browser sessions minted from one-time login links`.

### Chunk A2 — route and assets (executor 1)
1. `assets-source.ts`: `loadWebAssets: Effect<Option<Map<string, { gz: Uint8Array }>>>`; `embeddedAssets` (base64-gzip)
   when non-null, else read `../../../apps/web/dist` (from `import.meta.url`, `FileSystem`, no `node:*`) and gzip with
   `CompressionStream`; cached once per process.
2. `route.ts`: `webAppRoute({ kernel, assets })` → `MountedApp`. `GET` known path → asset (rules §2.4); unknown path
   without a dot → `index.html` (SPA); `POST /web/login` → Origin check, decode `{ code }` (Schema, ≤1 KiB), invoke
   `web.redeem` with a service invocation (`{ participant: { id: 'web-login', kind: 'service' } }`), pass
   `user-agent`/remote address; `WebFailure` → 401 `{ error, hint }`.
3. Tests first `test/route.test.ts` with `makeNodeHttpServer({ port: 0 })` + `fetch`, a temp dir as dist:
   `/` has the served meta, CSP and `no-store`; `/assets/x.js` gz + immutable; `/../etc/passwd` → 404; POST without
   Origin or a foreign Origin → 403; with same Origin → 200 `{ token }` then the same code → 401; no dist → 503 + hint.
4. Done: `pnpm exec vitest run plugins/web-app`. Commit `feat(web-app): serve the built web UI and the login exchange`.

### Chunk B0 — exposure (executor 2, own commit)
1. `exposure.ts` `adminOperations`, after `'relay.status'` (`:263`): `'web.login', 'web.sessions', 'web.revoke',
   'web.servers', 'web.open'` with `// Minting a browser login, listing and revoking browser sessions, and the servers
   this installation signs into: @admin.` `web.redeem` stays out of every group.
2. `remote-coverage.test.ts`: the five ids ∈ `exposureOf(['@default','@admin'])`, ∉ `exposureOf(['@default','@ui','@tools'])`;
   `web.redeem` ∉ `exposureOf(['@default','@admin','@ui'])`. Red first. Done: `pnpm exec vitest run apps/cli/test/remote-coverage.test.ts`.

### Chunk B — runtime wiring (executor 2)
1. `web-mount.ts` (FederationMount shape): `WebAppMount` service `{ app: Ref<Option<MountedApp>>, credentials:
   Ref<Option<(token) => Effect<Option<Authenticated>>>>, address: Ref<Option<string>> }`, made next to
   `makeFederationMount` (`profiles.ts:343`), provided next to `:460`. `web-builtin.ts` (relay-builtin shape): id `web`,
   `enabledByDefault: true`, manifest ops `web.*`, `load` registers route + resolver into `WebAppMount`.
2. `server.ts`: `ServerSettings.web?: { app, credentials }`. In `authenticate` (`:104`): on a token miss, call
   `credentials` → `Some` → `{ ...found, granted: live.granted }`. In `app` (`:119`), after mounts: `GET`/`HEAD` with no
   `upgrade` header, path not `/health` and not under `/invoke/`, or `POST /web/login` → `web.app`. After `bind` set
   `address` (skip wildcard hosts). Absent `web` → today's 404 (old behaviour, test 4).
3. `serve.ts`: after the two URL lines, if stdout is a TTY invoke `web.login {}` and print `web UI: <link>  (one use,
   expires <hh:mm>)` plus each warning; non-TTY prints `web UI: <url> — sign in with: mao web login`; failure (plugin
   off) prints nothing extra.
4. Tests first `packages/runtime/test/web-serve.test.ts` (server profile on port 0, temp home, tokens via env secret):
   1. `GET /` → 200 HTML with `maocode-served`; `GET /invoke/x` still 404 JSON; `/health` ok;
   2. `web.login` → POST code → WS `connect(url, { token: session })` → `threads.list` answers as the minting participant;
   3. `web.revoke` → the next call on that same socket fails `OperationDenied` (recheck);
   4. `plugins.builtin.web.enabled: false` → `GET /` 404 as before; a session token → Unauthenticated;
   5. denial: a `server.tokens` participant on `server.expose ['@default','@ui']` calling `web.login` → `OperationDenied`.
5. Done: `pnpm exec vitest run packages/runtime/test/web-serve.test.ts packages/runtime/test/server.system.test.ts`.

### Chunk C — the binary carries the UI (executor 3)
1. `build.ts` before rolldown: unless `--no-web`, spawn `node <repo>/apps/web/src/build.ts` with the existing
   `spawner` (exit ≠ 0 → `BuildFailed` hint `run node apps/web/src/build.ts to see Vite's error, or pass --no-web`;
   no new package export), then walk `apps/web/dist`, gzip each
   file (`CompressionStream`), base64, and add rolldown plugin `{ name: 'mao-web-assets', load(id) { if
   (id.endsWith('/plugins/web-app/src/embedded-assets.ts')) return 'export const embeddedAssets = ' + JSON.stringify(map) } }`.
   Log `web assets\t<n> files\t<KiB> KiB gz`.
2. Test first `apps/cli/test/build-web-assets.test.ts` (system, timeout 120 s with reason): `node apps/cli/build.ts
   --no-binaries --out-dir <tmp>`; one chunk contains `"/index.html"`; spawn `node <tmp>/mao.mjs serve --port 0` in a temp
   home whose cwd is not the repo → `GET /` 200 with `maocode-served` (proves embedded, not disk). `--no-web` → 503.
3. Record sizes in the commit body (baseline vs with web, `ls -l dist/mao-bun-bytecode`). Expected ≈ +1.6 MiB.

### Chunk D — browser: served mode, login page, live labelled list (executor 3)
1. `login/session.ts`: `stored(): Option<{ token, participant }>`, `save`, `clear` (localStorage `maocode.session`);
   `redeem(code)` POSTs `/web/login`. `viewer.ts`: `export const viewer = { participant: Option<string> }`, set by entry.
2. `entry.ts` hunk: `const served = meta('maocode-served') === '1'`; `viaRelay` gains `&& !served` on the meta clause;
   in `start()` before the pairing check: `#login=` → `history.replaceState(null, '', '/')`, lazy `login/session.ts`
   redeem+save (failure → login page with the error); served + session → `kernelClientLayer({ url:
   location.origin.replace(/^http/, 'ws'), token })`; served without session, or a 401 → lazy `login/login-page.ts`.
3. `login-page.ts`: Effect UI root (`BrowserHost.mountEffect` as in `effect-ui/island.ts:44`): heading `Sign in to
   maocode`, the host, the command `mao web login` in a copyable code block, a code paste field (for a link copied as
   text), the error and its hint; when `@ui` is missing it shows the §2.1 command. 390 px: one column, 44 px targets.
4. `thread-list-helpers.ts`: `export const creatorLabel = (thread, viewer: Option<string>) => Option<string>` — Some(id)
   when viewer is Some and differs; when None, Some(id) only if `createdBy.installation !== null`. `thread-list.ts`:
   subscription `threads` → `client.stream(threadsWatch, {})`, drop `Snapshot`, map to `Message.Refresh()`; row adds
   `h.span([h.Class(styles.creator), h.DataAttribute('creator', id)], [id])` before the age (truncate, `fg-subtle`, xs).
5. Tests: `thread-list-helpers.test.ts` (4 cases of `creatorLabel`). Two-process proof `served-ui.system.test.ts`
   (timeout 120 s): build CLI bundle once (`--no-binaries --out-dir`), process 1 `node <out>/mao.mjs serve --port 0`
   in home A (`server.expose ["@default","@ui"]`, token `secret:OWNER` participant `owner`, a second token `secret:MAC`
   participant `mac`, `MAOCODE_SCRIPTED_MODEL`); `mao web login --json` in-process on home A → link; Chromium (desktop
   1280×800 and phone 390×844, `touch: true`) opens it → `#connection[data-status="connected"]`, URL has no `#login`;
   process 2 `node apps/cli/src/main.ts threads new "from the mac" --remote-url <url>` with `MAOCODE_SECRET_…=MAC` →
   the row appears **without reload** with `[data-creator="mac"]`; no horizontal scroll at 390 (`scrollWidth ===
   clientWidth`); `pageErrors` empty (catches CSP violations). Screenshots `MAOCODE_SCREENSHOTS=1` →
   `apps/web/artifacts/served-{desktop,phone}-0{1-login,2-list}.png`. Red: before step 4 the row lacks the label and
   only shows after `page.reload()`.

### Chunk E — servers switcher (executor 1)
1. `servers.ts`: `web.servers`, `web.open` (HttpClient POST `<url>/invoke/web.login` body `{ origin: url }`, bearer =
   `Secrets.resolve`, 10 s timeout, decode `{ link, expiresAt }`, assert `new URL(link).origin === new URL(url).origin`).
   Errors carry hints (`unknown server <x>; mao web servers lists them`, `the server refused web.login: add "@admin" to
   its server.expose`, unreachable → address + `mao doctor --remote-url`).
2. Test first `servers.test.ts`: two real kernels+transport apps on port 0 → `web.open` returns B's link; a fake B that
   answers `javascript:alert(1)` → `WebFailure`; the stored secret value never appears in output or logs.
3. Settings › Servers island (copy `views/usage.ts` / `usage-body.ts` / `usage-component.ts`): list `web.servers`, each
   row `Open` → `web.open` → `location.assign(link)`; denied → hint. Two instances independent (rule 7 test).
   **main.ts hunk (lead applies once the other session's main.ts lands)**: near `main.ts:182` add
   `Bundle.withChild('servers', Servers, { … })` exactly like `usage`; in the tabs list at `main.ts:1117` add
   `{ value: 'servers', label: 'Servers', panel: children.servers.view(model, h, {}) }`. Until then the island is proven
   by its own test and `mao web open` works on every other channel.

### Chunk F — "from where" (executor 2, after remote-visibility A, B2, C)
Amend rv-A: `Handle.started` also takes `correlationId`; registry gains `sessionOf(correlationId): Option<SessionRecord>`.
Then in `plugins/server-clients`: `contribute(threadsCreate).observe` → on success, `sessionOf(CurrentInvocation.correlationId)`
→ row `server_thread_origins(thread PK, client_kind, client_name, host, remote_address, at)`; op `server.threadOrigins
{ threads: String[] ≤100 }` → `{ origins: [{ thread, client, host, address }] }`, `@admin` (B0-style own commit with
remote-coverage assertion). Row label becomes `mac · cachyos-x8664` (`creator · host`). Test: create via a registry
session with `host: 'mbp'` → origin row; in-process create → none.

## 5. Do not touch
`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/**`, `.agents/skills/**`, `AGENTS.md`, `PRINCIPLES.md`, effect-ui plan files
(`apps/web/src/web/effect-ui/**`, `apps/web/src/vite-config.ts`, `pnpm-workspace.yaml`), remote-visibility chunk files
except as listed in F, and other chunks' files.

## 6. Done criteria (lead)
1. `pnpm exec vitest run plugins/web-app packages/runtime/test/web-serve.test.ts apps/cli/test/remote-coverage.test.ts
   apps/web/test/thread-list-helpers.test.ts` → pass; system: `apps/cli/test/build-web-assets.test.ts`,
   `apps/web/test/served-ui.system.test.ts` → pass (rerun alone on a timeout).
2. `node --run typecheck` 0 errors; `node --run lint` no ratchet increase; `node --run fmt:check`; `node --run lint:unused`;
   `apps/web/test/bundle-budget.test.ts` still green (login page and session are dynamic imports).
3. Live: `node apps/cli/build.ts --targets linux-x64` → `ls -l dist/mao-linux-x64` ≤ baseline + 2 MiB; on CachyOS
   `mao serve` prints a `#login=` link; the Mac browser opens it and sees a thread the Mac CLI created with `--remote-url`.

## 7. Traps
1. `node --run`, never `pnpm run`; args after `--`. 2 s default test timeout; system tests set theirs with a reason.
2. No `node:*`: gzip with `CompressionStream`/`DecompressionStream`, files via `FileSystem`; `no-node-imports.test.ts`.
3. `apps/web/dist` is gitignored and stale-prone: chunk C must build it, tests must not rely on a developer's copy.
4. `entry.ts` `viaRelay` treats "no meta" as relay: forget `!served` and the served page tries to pair.
5. The served page must never log or store the code: strip `#login=` before any `await`.
6. `sw.js` caches `/` network-first and sanitizes only the meta token; the session lives in localStorage (never cached).
7. A bound wildcard host is not a browser origin: `web.login` fails with the hint instead of printing `http://0.0.0.0:…`.
8. Remote `threads new` still stores the client's cwd as `project` (trial bug 5): expected in the system test; not fixed here.

## 8. Questions for the user
1. Add `@ui` to the default `server.expose` (served UI works out of the box) or keep the explicit command (plan default)?
2. Print a login link on every TTY `mao serve` start (plan default), or only on `mao web login`?
3. `web` built-in on by default (plan default; zero cost until `/` is requested)?
4. Plain HTTP outside a tailnet (LAN): accept, or require `publicUrl` to be `https` for non-loopback/non-100.64/10 origins?

## Lead decisions 2026-11-26 13:10

1. `@ui` stays out of the default `server.expose`; when the served page lacks it, it says the exact `mao config set` command, and `mao serve`'s startup line says it too.
2. `mao serve` started in a terminal prints a login link (plan default); `mao web login` prints one on demand.
3. The `web` built-in is on by default.
4. Plain HTTP is accepted for loopback and tailnet origins (100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net); any other origin needs https unless `web.allowInsecureOrigins` names it, and then the page shows a warning bar.

## Lead decision 2026-11-26 13:50 (A/A2 landed, main 59a3bb60)

The built-in id `web` already belongs to the theme. The served-UI built-in is its own built-in `web-app` (config
`plugins.builtin.web-app.config`), on by default; it does not merge into the theme built-in.
