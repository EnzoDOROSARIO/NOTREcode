# Web app

A server serves the whole maocode web UI itself: `mao serve` answers `/` with the build it carries (`GET /`, `/assets/*`,
and each plugin's `/ui/frame/*` document under its own narrow policy). How a browser signs in is `web-auth`'s
([plugins/web-auth/README.md](../web-auth/README.md)).

- `web.servers` / `web.open <name>`: the servers this installation signs into (`plugins.builtin.web-app.config.servers`),
  and a fresh link minted by asking that server (`mao web open worker-a`). A stored token stays server-side.
- `web.serverInvoke` / `web.serverStart`: the new-thread page's start bar reads a paired server's folders and start
  options, and starts a thread there, with the token this installation keeps for it.
- The rail foot's Copy the maocode URL puts this server's address (`runtime.info`) on the clipboard.

## Configuration

`plugins.builtin.web-app.config`:

| Field     | Default | Meaning                                                                                                  |
| --------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `servers` | `[]`    | `{ name, url, token: "secret:ALIAS" }`, up to 32: the servers Settings › Servers and `mao web open` use. |

## Operations

| Operation          | Kind     | Exposure        | Purpose                                                              |
| ------------------ | -------- | --------------- | -------------------------------------------------------------------- |
| `web.servers`      | query    | `@admin`        | The configured servers, names and URLs only.                         |
| `web.open`         | mutation | `@admin`        | A fresh login link from a configured server.                         |
| `web.serverInvoke` | mutation | none (Internal) | One allowlisted read on a paired server, for the start bar.          |
| `web.serverStart`  | mutation | `@admin`        | Start a thread on a paired server and return the link that opens it. |
