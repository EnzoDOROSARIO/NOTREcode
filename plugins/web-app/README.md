# Web app

A server serves the whole maocode web UI (`mao serve` at `http://<host>:<port>/`), and a browser signs into it without
ever holding a `server.tokens` value.

- `web.login` mints one link: `<origin>/#login=<code>`. The code is 256 random bits, valid ten minutes, stored only as
  its SHA-256.
- The page reads the fragment, strips it with `history.replaceState`, and `POST /web/login` exchanges the code for a
  **browser session** token (`mws_` + 43 base64url, SHA-256 stored, 30 days by default, revocable). The route refuses a
  cross-origin `Origin`, and the token is kept in `localStorage` on that one origin.
- A session acts as the participant who minted the link, with the server's normal `server.expose`: it never widens
  exposure. The one exception is the owner credential `mao serve` mints on loopback or a tailnet address with the
  built-in exposure: its sessions also carry the owner's `@ui` and `@admin` groups, so a fresh home serves a working page
  without editing `server.expose`. `server.expose` remains every other token's ceiling; `web.login` says the command
  when a non-owner session is the one missing `@ui`.
- `web.sessions` lists sessions (never a token), `web.revoke { id, confirm: true }` ends one. The runtime re-reads the
  row on every call of the connection the session opened, so a revoke refuses its very next call.
- `web.extend { id, days }` pushes a session's expiry out from now (never backwards, 1–365 days), so a long day, an
  overnight run or an agent working past the deadline keeps its browser signed in instead of needing a new link nobody is
  watching for. Past `sessionMaxDays` from the session's creation the call stops for a person's approval — an agent can
  ask for a longer session but never grant itself one — and a revoked or expired session matches no row, so nothing
  brings it back. Settings › Session is the page's own way in: it shows when this browser signs out and extends it by a
  day or a week; the command line (`mao web extend <id> --days 7`), the agent tool and the MCP tool are the same
  operation.
- **Idle window** (`plugins.builtin.web-app.config.sessionIdleHours`, unset by default): a session that nobody used for
  that many hours is signed out, counted from its last authenticated call (or its creation, if it was never used). A
  session passed its window is refused by the resolver — a browser already connected is told `signed out after N hours
  idle; open the link again or run mao web login` on its next call — and `web.sessions` keeps listing it with the moment
  it went idle (`idleAt`, also in `--json`) until a sweep ends it. Unset, nothing changes: a session lives until it
  expires however long it sits unused. The owner/CLI token is not a browser session and is never idled out. Extending a
  session does not wake it: `web.extend` moves the expiry and still asks a person past `sessionMaxDays`.
- **Ask the owner** (the sign-in page's Request access button, with an optional name): `web.requestAccess` creates a
  pending request that expires in five minutes and shows a two-word match code while the page polls
  `web.requestStatus`. The owner gets a `web.access-request` notification (neutral contract, kind owned by this plugin, audience the configured owner) with Approve and Deny actions that run `web.approveAccess` / `web.denyAccess` with the request id as the clicker, re-checked when they run; deciding the request anywhere closes it. The owner also sees the request in `mao web requests` (or the Access
  requests panel), compares the code and approves (`web.approveAccess`) or denies (`web.denyAccess`). Approval hands the
  browser a session on its next poll, acting as the approving owner; denial and expiry say so and the page falls back to
  a login link. The browser's request id is stored only as a hash and never appears in a list, a notification or a span;
  pending requests are capped at 5 per address and 20 per installation (HTTP 429), and nothing is granted without the
  owner's explicit action. A viewer role needs a read-only exposure group this installation does not have yet, so v1
  signs the owner in only and `web.approveAccess { as: "viewer" }` refuses with that reason.
- `web.servers` / `web.open <name>`: the servers this installation signs into (`plugins.builtin.web-app.config.servers`), and
  a fresh link minted by asking that server (`mao web open worker-a`). A stored token stays server-side.
- `web.guestLogin` / `web.guestSessions` / `web.guestRevoke` are the `invites` plugin's plumbing, Internal (no group, no
  tool): an invitation's link signs in numbered guests (`guest:<inviteId>:<n>`), each session carrying the `@guest`
  ceiling, so a browser joiner reaches only the one thread its invitation shared and only that operation family.

`web.redeem` is never exposed: only the `/web/login` route calls it, as a service, and it is rate limited to 20 failed
redeems a minute per address.

## Configuration

`plugins.builtin.web-app.config`:

| Field                    | Default       | Meaning                                                                                                  |
| ------------------------ | ------------- | -------------------------------------------------------------------------------------------------------- |
| `publicUrl`              | —             | The origin a browser reaches, when the bound address is not it (a VPS, a reverse proxy, a tailnet name). |
| `servers`                | `[]`          | `{ name, url, token: "secret:ALIAS" }`, up to 32: the servers Settings › Servers and `mao web open` use. |
| `loginTtlSeconds`        | `600`         | How long a login link stays redeemable (30–3600).                                                        |
| `sessionDays`            | `30`          | How long a browser session lives (1–365).                                                                |
| `sessionMaxDays`         | `sessionDays` | The longest a session may live, and what `web.extend` may reach without a person's approval (1–365).     |
| `sessionIdleHours`       | —             | Hours a session may go unused before it is signed out (1–720). Unset: no idle window, today's behaviour. |
| `requestTtlSeconds`      | `300`         | How long an owner-approved sign-in request waits (1–3600).                                               |
| `requestLimitPerAddress` | `5`           | Pending sign-in requests one address may hold; more are refused with HTTP 429.                           |
| `requestLimit`           | `20`          | Pending sign-in requests the installation may hold; more are refused with HTTP 429.                      |
| `allowInsecureOrigins`   | `[]`          | Hosts (`host` or `host:port`) whose plain-HTTP origin mints links anyway.                                |

Plain HTTP is accepted for loopback (`localhost`, `127.0.0.0/8`, `::1`) and tailnet origins (`100.64.0.0/10`,
`fd7a:115c:a1e0::/48`, `*.ts.net`). Any other origin needs https, unless `allowInsecureOrigins` names it: then the link
is minted with a warning that the page shows as a warning bar, because the session token travels in the clear.

```sh
mao config set server.expose '["@default","@ui"]'
mao web login --origin https://worker-a.example.ts.net:3000
mao web sessions
mao web revoke <id> --confirm
mao web requests                     # who asks; compare the two-word match code
mao approve <match code>             # or mao deny <match code>; the waiting page shows the command
```

## Operations

| Operation            | Kind     | Exposure        | Purpose                                                                             |
| -------------------- | -------- | --------------- | ----------------------------------------------------------------------------------- |
| `web.login`          | mutation | `@admin`        | Mint a single-use login link (with a terminal QR code).                             |
| `web.redeem`         | mutation | none (Internal) | Exchange a code for a session token; the `/web/login` route calls it.               |
| `web.sessions`       | query    | `@admin`        | List browser sessions; never a token.                                               |
| `web.revoke`         | mutation | `@admin`        | End a session; `confirm: true` required.                                            |
| `web.extend`         | mutation | `@admin`, `@ui` | Push a session's expiry out; past `sessionMaxDays` a person approves it.            |
| `web.servers`        | query    | `@admin`        | The configured servers, names and URLs only.                                        |
| `web.open`           | mutation | `@admin`        | A fresh login link from a configured server.                                        |
| `web.requestAccess`  | mutation | none (Internal) | A browser asks the owner to sign it in; the `/web/request` route calls it.          |
| `web.requestStatus`  | query    | none (Internal) | The browser's poll for one request; approved answers its one session token.         |
| `web.accessRequests` | query    | `@admin`        | Pending requests with their match codes; never the browser's request id.            |
| `web.approveAccess`  | mutation | `@admin`        | Approve one pending request; the browser signs in as the approving owner.           |
| `web.denyAccess`     | mutation | `@admin`        | Refuse one pending request, finally.                                                |
| `web.guestLogin`     | mutation | none (Internal) | An invitation's capped, expiring browser link for one thread.                       |
| `web.guestSessions`  | query    | none (Internal) | Who signed in through one invitation; never a token or address.                     |
| `web.guestRevoke`    | mutation | none (Internal) | End one invitation's guests: their next call is refused, unused codes stop working. |

## Where it plugs in

`src/contracts.ts` holds the operations, `src/settings.ts` the config, `src/store.ts` the SQLite tables
(`web_logins`, `web_sessions`, `web_access_requests`; an invitation's prefix, ceiling and use cap live on the login row,
and a request stores only the hash of the browser's request id), `src/resolver.ts` the transport credential resolver, and
`src/plugin.ts` the implementations plus their CLI/exposure entries. The approved browser session is minted when the
page polls, so the store never holds a raw session token. The runtime
registers the resolver after `server.tokens` misses and mounts the route (`web.route`) on the server profile; absent that
wiring, the plugin only answers its operations.
