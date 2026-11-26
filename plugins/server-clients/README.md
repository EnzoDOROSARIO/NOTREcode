# @maocode/server-clients

Who is connected to this installation's `mao serve` right now, what each client is running, and the history of past
sessions. Answers the user's question "can another machine see which `mao` runs are ongoing here?" from the serving
installation itself: `mao server clients --remote-url <address>` lists every session, `mao server history` reads the rows
it kept, and the owner's inbox gets one item the first time a remote client connects from a machine never seen before.

## Operations

| Operation         | Kind         | CLI (generated)                                     | What it does                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ------------ | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.clients`  | query        | `mao server clients [--remote-url <address>]`       | Every session of the serving process: participant, transport (`websocket`, `relay`, `http`), how it proved who it is (`token`, `device` peer, `peer`), the client it says it is, address and host, when it opened, calls made, in-flight calls with the thread each touches, and `self` for the caller's own session. `serving: false` + a hint in a process that runs no server. |
| `server.history`  | query        | `mao server history [--limit n] [--participant id]` | Past sessions, newest first, from SQLite: one row per session (never per call), open and closed, with `historyDays` retention (default 30). Works in any process on the installation's home, including one that serves nothing.                                                                                                                                                   |
| `server.activity` | subscription | — (follow with `mao ops watch server.activity`)     | The `server.clients` answer first, then one new answer per change (a session opens or closes, a call starts or ends), at most four per second (`activityThrottleMillis`, default 250).                                                                                                                                                                                            |

One `exposeTools` declaration gives `server.clients` and `server.history` as agent tools, MCP tools, generated `mao`
commands and palette actions; the subscription is internal like `presence.changed` (tools are unary). Recorded session
against a real `mao serve --port 0` on a temp home: [artifacts/server-clients-session.txt](artifacts/server-clients-session.txt).

## Authorization: `@admin` only

All three operations are in the runtime's `adminOperations` (chunk B1), so only a token whose `server.expose` lists
`@admin` may call them through the transport; `@default` and `@ui` tokens are refused with `OperationDenied`, not served
a shortened list. The reason is rule 11: the answer names every connected participant, the address and host each one
came from, and the id of the thread each in-flight call touches — including the owner's own Mac seen from a phone. The
refusal is pinned two ways: `apps/cli/test/remote-coverage.test.ts` checks the exposure groups, and the plugin test opens
a real `serveSocket` with `exposureOf(['@default','@ui'])` and expects `OperationDenied` for the whole family, then serves
`server.clients` to `@admin`.

A process with no server answers `serving: false` with `No server runs in this process; start it with mao serve, then run
mao server clients --remote-url <address>` instead of an empty list, so a local `mao` never looks like an idle server.

## Cost: nothing while nothing serves

1. The runtime creates one `ConnectionRegistry` only in the `server` profile (and only while this built-in is enabled);
   the transport, and the relay host for its paired devices, report sessions and in-flight calls into it. Every other
   profile and process pays nothing: no registry, no rows, no fiber.
2. Setup in a serving process closes rows a crash left open, then subscribes. Listeners are plain callbacks: they only
   enqueue into a `Queue.sliding(256)`, and one scoped fiber writes. A slow database drops the oldest signal, never the
   transport's call.
3. One row per session, not per call. `calls` and `closedAt` are updated when the session closes; in-flight state is
   memory only and never written.
4. Retention needs no timer: the first session open after an hour prunes closed rows older than `historyDays`.
5. A serving process creates the session table once at boot, because the crash-close needs it; any other process creates
   it on the first `server.history` call, and a process that only calls `server.clients` never touches storage.

## Decision: notify once per new remote (participant, host)

`socket` and `http` sessions whose address is not loopback (a relay channel always is) and whose `(participant, host)`
pair never appeared in the table send the owner one inbox item through `notifications.send`: title `New remote client`,
body `<client name or transport> on <host or address> as <participant>`, source `{ kind: 'server', id: <session id> }`.
The default is **on** because it is rare (once per new machine), spends no tokens, money or machine time, and is the one
signal that catches a leaked `server.tokens` secret used somewhere else; `notifyNewRemoteClient: false` turns it off.
The owner is the runtime's configured participant, read through `runtime.info` at notify time (importing
`@maocode/runtime` here would be a workspace cycle: the runtime is what loads this plugin). A missing inbox logs at debug
and never fails the session.

The notification names the participant id only. A token or `secret:` value never enters a row, a log or the inbox body.

## Configuration (`plugins.builtin.server-clients.config`)

| Key                      | Default | Meaning                                                                                                                                                        |
| ------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `historyDays`            | `30`    | Days of closed sessions `server.history` keeps; older rows are pruned when a session opens (max once/hour).                                                    |
| `notifyNewRemoteClient`  | `true`  | Inbox item for the first remote session of a `(participant, host)` pair.                                                                                       |
| `activityThrottleMillis` | `250`   | Shortest interval between `server.activity` answers (four per second at the default).                                                                          |
| `httpIdleMillis`         | `60000` | How long an HTTP client's record survives without a call before `server.clients` drops it; the registry is built at boot, so a change applies after a restart. |
| `panel`                  | `true`  | Contribute the status-bar chip and the Clients panel (the panel half lands with the web UI chunk).                                                             |

## Tests

`plugins/server-clients/test/server-clients.test.ts` drives the real plugin on the real kernel, the real transport
`serveSocket` over an in-memory socket pair, a real `ConnectionRegistry` and real SQLite: no server → `serving: false`
and no table; two tracked sessions → `remote`, `activeTurns`, in-flight thread and `self`; close → `server.history`
row and `server.activity` answers after open and after close; the never-seen notification once per pair, off with
`notifyNewRemoteClient: false`, never for loopback; a row past `historyDays` pruned on the next open; and the
`@default`/`@ui` denial with the `@admin` answer. The notification test loads the real inbox, threads and runs plugins,
with a `runtime.info` fixture standing in for the runtime's owner participant.
