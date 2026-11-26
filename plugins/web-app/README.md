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
- `web.servers` / `web.open <name>`: the servers this installation signs into (`plugins.builtin.web-app.config.servers`), and
  a fresh link minted by asking that server (`mao web open cachyos`). A stored token stays server-side.
- `web.guestLogin` / `web.guestSessions` / `web.guestRevoke` are the `invites` plugin's plumbing, Internal (no group, no
  tool): an invitation's link signs in numbered guests (`guest:<inviteId>:<n>`), each session carrying the `@guest`
  ceiling, so a browser joiner reaches only the one thread its invitation shared and only that operation family.

`web.redeem` is never exposed: only the `/web/login` route calls it, as a service, and it is rate limited to 20 failed
redeems a minute per address.

## Configuration

`plugins.builtin.web-app.config`:

| Field                  | Default | Meaning                                                                                                  |
| ---------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `publicUrl`            | —       | The origin a browser reaches, when the bound address is not it (a VPS, a reverse proxy, a tailnet name). |
| `servers`              | `[]`    | `{ name, url, token: "secret:ALIAS" }`, up to 32: the servers Settings › Servers and `mao web open` use. |
| `loginTtlSeconds`      | `600`   | How long a login link stays redeemable (30–3600).                                                        |
| `sessionDays`          | `30`    | How long a browser session lives (1–365).                                                                |
| `allowInsecureOrigins` | `[]`    | Hosts (`host` or `host:port`) whose plain-HTTP origin mints links anyway.                                |

Plain HTTP is accepted for loopback (`localhost`, `127.0.0.0/8`, `::1`) and tailnet origins (`100.64.0.0/10`,
`fd7a:115c:a1e0::/48`, `*.ts.net`). Any other origin needs https, unless `allowInsecureOrigins` names it: then the link
is minted with a warning that the page shows as a warning bar, because the session token travels in the clear.

```sh
mao config set server.expose '["@default","@ui"]'
mao web login --origin https://cachyos.example.ts.net:3000
mao web sessions
mao web revoke <id> --confirm
```

## Operations

| Operation           | Kind     | Exposure        | Purpose                                                                             |
| ------------------- | -------- | --------------- | ----------------------------------------------------------------------------------- |
| `web.login`         | mutation | `@admin`        | Mint a single-use login link (with a terminal QR code).                             |
| `web.redeem`        | mutation | none (Internal) | Exchange a code for a session token; the `/web/login` route calls it.               |
| `web.sessions`      | query    | `@admin`        | List browser sessions; never a token.                                               |
| `web.revoke`        | mutation | `@admin`        | End a session; `confirm: true` required.                                            |
| `web.servers`       | query    | `@admin`        | The configured servers, names and URLs only.                                        |
| `web.open`          | mutation | `@admin`        | A fresh login link from a configured server.                                        |
| `web.guestLogin`    | mutation | none (Internal) | An invitation's capped, expiring browser link for one thread.                       |
| `web.guestSessions` | query    | none (Internal) | Who signed in through one invitation; never a token or address.                     |
| `web.guestRevoke`   | mutation | none (Internal) | End one invitation's guests: their next call is refused, unused codes stop working. |

## Where it plugs in

`src/contracts.ts` holds the operations, `src/settings.ts` the config, `src/store.ts` the two SQLite tables
(`web_logins`, `web_sessions`; an invitation's prefix, ceiling and use cap live on the login row), `src/resolver.ts` the
transport credential resolver, and `src/plugin.ts` the implementations plus their CLI/exposure entries. The runtime
registers the resolver after `server.tokens` misses and mounts the route (`web.route`) on the server profile; absent that
wiring, the plugin only answers its operations.
