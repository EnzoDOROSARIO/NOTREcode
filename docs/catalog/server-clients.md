---
readme: plugins/server-clients/README.md
recordings: plugins/server-clients/artifacts/server-clients-session.txt
---

Who is connected to this installation's `notre serve` right now, what each client is running, and the history of past sessions. Answers "can another machine see which `notre` runs are ongoing here?" from the serving installation: `notre server clients --remote-url <address>` lists every session, `notre server history` reads the rows it kept, and the owner's inbox gets one item the first time a remote client connects from a machine never seen before. On by default; a process that runs no server stores nothing.

## Use cases

1. **See what a phone or a teammate is doing on this server**: each session names the participant, the transport (`websocket`, `relay`, `http`), how it proved who it is (`token`, `device`, `peer`), its address and host, and every in-flight call with the thread each touches, so a long-running turn is attributable to a person.
2. **Check from a script or a reviewer agent**: `notre server clients` prints the same list and `server.activity` streams the answer on each open, close, or call boundary (at most four per second); `self` marks the caller's own session.
3. **Audit after the fact**: `notre server history` lists one row per session, never per call, with when it opened and closed and how many calls it made, from any process on the installation's home. Rows past `historyDays` are pruned.
4. **Notice a leaked token**: the first remote session of a never-seen `(participant, host)` pair puts one item in the owner's inbox; `notifyNewRemoteClient: false` turns it off.
5. **Watch it in the web UI**: a status-bar chip counts the remote sessions and the turns running and opens the list of sessions, and a Clients panel shows who, what client, where, since when and the calls in flight with a History tab; both hide themselves when the token lacks `@admin` and work at 390 px.

## Key settings

1. `server-clients.historyDays`: days of closed sessions `server.history` keeps (default 30); older rows are pruned when a session opens.
2. `server-clients.notifyNewRemoteClient`: one inbox item per new remote `(participant, host)` pair (default on).
3. `server-clients.activityThrottleMillis`: shortest interval between `server.activity` answers (default 250 ms, four per second).
4. `server-clients.httpIdleMillis`: how long an HTTP client's record survives without a call before `server.clients` drops it (default 60 s).
5. `server-clients.panel`: contribute the status-bar chip and the Clients panel.
