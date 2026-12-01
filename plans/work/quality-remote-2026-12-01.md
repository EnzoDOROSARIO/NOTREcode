# QA report — remote, Linux CLI client against a Linux `mao serve` (2026-12-01)

Surface: **remote** (a `mao serve` on this box, driven from a second scratch home by `--server` / `--remote-url`).
Host: CachyOS, Linux 6.18.65, Node 24.21.0, pnpm 12.23.0.
Build under test: `0ed5dd560` (branch `gd4-dogfood-remote`), `node apps/cli/build.ts --no-binaries` → `apps/cli/dist/mao.mjs`.
Server: `MAOCODE_HOME=~/fleet/tmp/qa-remote-server`, `mao serve --port 0` → `http://127.0.0.1:44845` (pid 289047, restarted as 301079 on the same port).
Client: `MAOCODE_HOME=~/fleet/tmp/qa-remote-client`, project `~/fleet/tmp/qa-remote-proj`.
Isolation: `~/.maocode` untouched (its `ls -la` before and after the session is identical; the client home's keyring service is the scratch one, `maocode-6d46c93e`), the live `:7340` server was never contacted, no process outside the two PIDs above was signalled.

How it was driven: the CLI only, as the docs print it — `mao serve`, `mao servers add`, then `--server <name>` on threads, messages, runs, plugins, approvals and config, plus the failure paths (wrong code, duplicate name, server down, server restarted). No browser pass; the web UI was reached only through `mao web login` / `mao web open` links.

## Blockers

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1   | `mao servers add box <#login= link>` (pairs, prints `paired box · http://127.0.0.1:44845`), then `mao usage --server box`, `mao threads show <id> --server box`, `mao config get server.host --server box`, `mao secrets backends --server box` | `error: secret:SERVER_BOX is not set: export MAOCODE_SECRET_SERVER_BOX in the server's environment, or write the value to /home/astahmer/fleet/tmp/qa-remote-client/secrets/SERVER_BOX (mode 0600)` / `hint: Run \`mao secrets set SERVER_BOX\`, or export MAOCODE_SECRET_SERVER_BOX in the server's environment.` — exit 4. Reproduced with the token in the Secret Service (`box`) **and** in the plain file store (`box2`, `token stored as secret:SERVER_BOX2 in file`), while `mao threads list --server box`, `mao runs list --server box`, `mao status --server box`, `mao plugins list --server box`, `mao inbox list --server box` (file store) all answer normally | Every command that advertises `--server` reaches the paired server with the token `mao servers add` stored; nothing asks me to export the server's own token on the client | blocker | fixed — `758d14967` |
| 2   | `mao threads show <id> --server box` when the pairing's token is in the OS keyring, versus `mao inbox list --server box` | `mao inbox list --server box` also failed with the same `secret:SERVER_BOX is not set …` exit 4 before the client home gained a `secrets/store.json`; after that it works. So the set of broken commands grows when the token lives in the desktop keyring rather than the file store | The store the token happens to be written to is invisible to the user: a pairing works the same whether it landed in the keyring or a file | blocker | fixed — `758d14967` (same cause as #1) |

## Major

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 3   | `mao threads list --remote-url http://127.0.0.1:44845` (the flag `--help` documents as "this `mao serve` address (e.g. after `mao serve --port 0`)"), on a home that has that server paired under `box` | `error: this installation has no server token, so a local command cannot reach its server` / `hint: Add a token with \`mao config edit\` (server.tokens)…, or run \`mao serve\` on a loopback bind: it mints secret:SERVER_OWNER itself. A remote server can be paired with \`mao servers add\` instead.` — exit 2. Same for `--remote`, and for `mao doctor --remote-url http://127.0.0.1:44845`, which is the command `mao servers add`'s own "server down" hint prints. `mao tui --url http://127.0.0.1:44845` **does** connect, because it looks the address up in the pairing | An address I already paired resolves to that pairing's token, the way `mao tui --url` already does it (`serversOf(config).find(entry => sameAddress(entry.url, options.url))`, `apps/cli/src/commands/tui.ts`); at minimum the hint names `--server box`, which is what the user has | high | fixed — `7797435ce` |
| 4   | `mao threads list --server box` after `kill <the serve pid>` (server down) | `error: could not reach the installation's server at http://127.0.0.1:44845: Transport error (POST http://127.0.0.1:44845/invoke/threads.list)` / `hint: Start it with \`mao serve\` on that address (config server.host/server.port), or pass --url with the address it printed.` — exit 1, 920 ms | Three separate wrong claims for a **paired** server: it is not "the installation's server"; its address is not `config server.host/server.port`, it is the `web-app.servers` entry; and `--url` is not a flag any command takes (`--remote-url`). "Start it" is advice nobody on this machine can follow | medium | fixed — `7797435ce` |

## Minor

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 5   | `curl -X POST $URL/web/request -d '{"name":"qa-remote"}'` → `{"requestId":"kU_…","matchCode":"unfair-group",…,"approveCommand":"mao approve unfair-group","otherHome":true}`, then run that command as printed on the client home | `error: no pending sign-in request unfair-group` / `hint: List them with \`mao web requests\`, then pass the id or the two-word match code the waiting page shows; a request expires five minutes after it is made.` — and `mao web requests` on the same home answers `nobody is waiting to sign in.` / `looked in /home/astahmer/fleet/tmp/qa-remote-client, where no \`mao serve\` is running: a page asks the installation that serves it. On that machine run \`MAOCODE_HOME=<its home> mao web requests\`…` | The JSON already knows the request belongs to another home (`otherHome: true`); the hint names `--server <name>` (which works — `mao approve unfair-group --server box` reached the server) instead of sending the user to another installation's home directory | medium | open — order 1 |
| 6   | `mao servers list` after pairing the same address twice (`box`, `box2`) | `box  http://127.0.0.1:44845` / `box2 http://127.0.0.1:44845` — no note that one address carries two tokens | A second name for one address is either refused or flagged; it is the state that makes #3's address lookup ambiguous | low | open — order 2 |
| 7   | `mao runs inspect <id> --server box` | `error: the tracing plugin is built in and disabled, so mao runs inspect c7677721-… is not a command` / `hint: Enable it: mao plugins enable tracing. See what it does: mao plugins info tracing.` | Reads as a routing bug for a moment, but the hint names both the cause and the command, and `mao help runs` says the same up front. Not filed as a defect; recorded so the next session does not re-file it | low | open — no action |

## Checked and NOT a problem

| Step | Measurement |
| ---- | ----------- |
| `mao servers add` failure paths | bad code: `error: http://127.0.0.1:44845 refused the code: this login link is not valid`, exit 2; duplicate name: `error: a server is already named box` + `--replace` in the hint, and `--replace` exists in `mao servers add --help`, exit 2; unreachable: `error: could not reach http://127.0.0.1:49999: Transport error (POST …)`, exit 1 |
| `mao servers remove box2 --yes` then `mao usage --server box2` | `removed box2; its token is deleted`, then `error: no server is named box2` + `hint: Pair it with \`mao servers add box2 <url> --code <code>\`, or use one of: box.` — the exit code is 0 for the refusal, matching the rest of the CLI's rendered failures |
| Fail-fast when the paired server is down | 920 ms (`threads list --server box`), 895 ms (`status --server box`) — inside the ~1 s the last session asked for; filed only for the wording (#4) |
| Remote command wall time (3 runs each, this box) | `threads list --server box` 991 / 1104 / 1269 ms; `servers list` 782 / 791 / 745 ms; `status --server box` 1222 / 1261 / 1144 ms. A remote call pays one process boot plus one HTTP round trip; no per-command outlier |
| `--json` on a failure | `{"schemaVersion":1,"ok":false,"error":{"code":"not_found","message":"secret:SERVER_BOX is not set…"}}` on **stderr**, exit 4 — as `--help` documents |
| `mao threads new --server box "ghost" --project /nope/on/this/box` | `{"schemaVersion":1,"ok":false,"error":{"code":"operation_failed","message":"/nope/on/this/box does not exist on the machine that records this thread","hint":"Pass --project with an existing directory on the server, or omit it to use the server's own project."}}` — the client path is not silently recorded |
| `mao chat <thread> "…" --server box --model offline/default` | Prints the offline-fallback preamble and `run c7677721-…: completed`. Compared with the local `mao chat "say hi" --model offline/default`, which prints exactly the same two lines and no answer: the empty answer is the offline model's, not the remote path's. Not filed |
| Restart on the same port | `kill 289047`, `mao serve --port 44845` again → `mao threads list --server box --all` and `mao runs list --server box` answer immediately with the old pairing; no re-pair needed |
| `mao server clients --server box` | `2 connected · 0 remote · 0 running` with one row per session. On this box the client **is** the same machine, so `remote` stays 0: this host cannot falsify the remote/loopback split |

## What worked (do not regress)

1. `mao serve --port 0` mints `secret:SERVER_OWNER` itself and prints `http://…`, `ws://…` and a one-use `#login=` link; the port it chose is in all three lines.
2. `mao servers add box '<#login= link>'` → `paired box · http://127.0.0.1:44845`, and `token stored as secret:SERVER_BOX in secret-service` names the store it used. `mao servers list` and `mao web servers` agree.
3. Threads end to end over the wire: `threads new --json` (the server's own project unless `--project` names an existing path there), `threads list`, `chat` (prints `run <id>: completed`), `runs list` showing `agent.turn completed` for that id, `threads archive` → `archived <id> since 2026-12-01T03:41:36.276Z`.
4. Plugins over the wire: `plugins list --server box` (59 builtins, disabled rows marked `○`), `plugins disable backlog --server box` → `disabled backlog / /home/astahmer/fleet/tmp/qa-remote-server/config.json: plugins.builtin.backlog.enabled = false / generation 3 (no plugin changed)`, and the list then shows it off. `plugins info threads --server box` too.
5. The browser sign-in flow driven with `curl`: `POST /web/request` → request id + `unfair-group` + `mao approve unfair-group`; `mao web requests --server box` lists the row with its match code and expiry; `MAOCODE_HOME=<server home> mao approve unfair-group` → `approved 3064J-3R33J: the browser signs in as local on its next poll.`; `POST /web/request/status` then returns `{"_tag":"Approved","token":"mws_…"}`. `mao approve … --server box` also reaches the server.
6. A refusal from the other end reads correctly: `mao budgets --server box` → `error: budgets.list was refused by transport: budgets.list is not exposed by this server` + a hint naming the exposure setting.
7. `mao status --server box` describes the **server** (mode `server`, the server's home, its project, `server http://127.0.0.1:44845`) while the client stays untouched.
8. `mao web open box` mints a link on the server: `open http://127.0.0.1:44845/#login=…`; `mao web login --server box --json` gives `{link, qr}`.

## Open question I could not settle

Whether the `remote` count in `mao server clients` is wrong or merely correct-for-loopback. The client connects from `127.0.0.1` on the same box, so `2 connected · 0 remote · 0 running` may be exactly right; the check that decides it is a second machine (or a container with its own address) running `mao threads list --server box` while `mao server clients --server box` is read on the server — the row's `host` column then says the far machine's name.

## Limits

- One host, one machine: client and server share a box, so hostname/address mismatch, Tailscale, a DSH remote thread and a real phone were not exercised.
- CLI only. The web UI and the TUI were reached (`mao web open`, `mao tui --url` booted and connected: `remote ○ connecting`), but no Playwright pass and no screenshot matrix: no 390 px, light/dark or desktop-narrow evidence exists for this session.
- The `secret-service` backend on this box is unlocked and session-scoped; a headless server with no keyring would take the file store and the shape of #2 changes.
- `mao serve --port 0` was used because the work order requires it, so the pairing's stored address is ephemeral by construction; every restart used `--port 44845` to keep one pairing comparable.

## Fixes landed in this session

| Finding | Commit | What changed | Failing first |
| ------- | ------ | ------------ | ------------- |
| #1, #2 | `758d14967` | A `--server` call keeps the entry that serves `secrets.lookup` (`secret-stores`) in its boot set, narrowed or not: `withCoreRuntime` takes `secrets: true` and both remote paths pass it (the caller a contributed command gets, the core boot a generated one falls back to). The paired token now resolves wherever the pairing wrote it — Secret Service, keychain or the plain file — while local calls are untouched. | `apps/cli/test/remote-narrowed-boot.system.test.ts`: builds the CLI, pairs a client home, then asserts `usage --server`, `config get --server` and `threads show --server` reach the server. Red before with the session's verbatim `secret:SERVER_VPS is not set …`, green after. It builds a bundle on purpose: the boot narrowing only happens there, which is why the in-process suite was green while the app was broken. |
| #3 | `7797435ce` | `--remote-url <address>` still uses this installation's own token (a pinned expectation in `remote-servers.test.ts`), but when the address is one a pairing holds, the no-token hint names it: "pass `--server box`, which carries its token" instead of "add a token with `mao config edit`". An address nothing knows keeps the pairing advice it had. `sameAddress` moved from the TUI command to `servers-config.ts`, where both readers of a pairing find it. | `apps/cli/test/remote-servers.test.ts`, `an address a pairing already holds is reachable advice, not a config edit`: red on `expected 'Add a token with \`mao config edit\`…' to include '--server vps'`. |
| #4 | `7797435ce` | A paired server that does not answer is reported as itself — `could not reach the paired server box at http://…` — with the pairing commands that repair it (`mao servers list`, `mao servers add box <url> --replace`) and the plain statement that this machine cannot start it. The local case keeps its hint, now spelling `--remote-url` instead of a `--url` flag no command takes. | `apps/cli/test/remote-servers.test.ts`, `an unreachable server is reported as the server it is`: red on `expected 'could not reach the installation\'s server at…' to include 'paired server vps'`. |

Re-driven on the running app after the rebuild (`dist/.source-commit 7797435ce`, the same scratch homes and the same `box` pairing in the Secret Service):

```text
$ mao threads show 96657a5f-… --server box        # was: error: secret:SERVER_BOX is not set…, exit 4
remote dogfood thread
  id      96657a5f-5e4f-414b-b398-8b35b4ed245c
$ mao usage --server box                          # was: the same exit 4
agent:default	1 calls	68 in	49 out	0 cached (0% hit)	$0.0000	1 estimated
$ mao config get server.host --server box         # was: the same exit 4
server.host = 127.0.0.1
$ mao secrets backends --server box               # was: the same exit 4
BACKEND      WRITES  STATE    WHERE
secret-serviceyes     ready    the Secret Service keyring (service maocode-f8501a9d)
$ mao threads list --remote-url http://127.0.0.1:44845
hint: That address is the server `box` this installation paired: pass `--server box`, which carries its token. …
$ kill 301079; mao threads list --server box
error: could not reach the paired server box at http://127.0.0.1:44845: Transport error (POST …/invoke/threads.list)
hint: Check that `mao serve` is running there and still bound to that address: `mao servers list` shows every pairing, and `mao servers add box <url> --replace` points this one at a new address once its `mao web login` prints a code. This machine cannot start it.
```

Gates per commit: `node --run typecheck` (current), `node --run lint` (0 errors, 556 warnings within caps, no cycles, knip within caps), `node --run fmt:check`, the touched suites (`remote-servers.test.ts` 6 passed, `tui-remote.test.ts`, `remote-coverage.test.ts`, `command-boot.test.ts`, and the new system test 1 passed), `node verification/src/scratch/main.ts map --check` (116 features cover 761 operations), `node --run features:check` (the same uncovered `runs`/`team`/`threads` rows as `main@origin`; no operation was added).

**Verified:** `pnpm exec vitest run apps/cli/test/remote-servers.test.ts apps/cli/test/remote-narrowed-boot.system.test.ts` → 7 passed; the five re-driven commands above against the live paired server.
**Unverified:** a second machine (the whole session is one host), the macOS keychain path (same code, different backend binary), and the browser/TUI flows those messages also feed.

## Remaining work orders

Open findings, each mechanical: the file that owns the change, the test that must fail first, and what landing
means. Nothing here needs a design decision bigger than the one named in its row.

### Order 1 — finding #5, `medium`: a sign-in request from a paired client names another installation's home

- **Own**: `apps/cli/src/served.ts:139` (the `looked in <home>, where no \`mao serve\` is running … On that machine run
  \`MAOCODE_HOME=<its home> mao web requests\`` next step) and `plugins/web-app/src/plugin.ts:336` (`pageHintOf`, which
  already computes `otherHome` and prints `mao approve <match code>` with no `--server`).
- **Failing-first**: a new `apps/cli/test/web-requests.test.ts` on the harness (`runCliIn`, no server): a client home
  whose `web-app.servers` holds one pairing and which runs no `mao serve` must answer `mao web requests` with the
  `--server <name>` form, not `MAOCODE_HOME=…`; and the `POST /web/request` answer must carry an approve command that
  works on the machine that reads it (decide there whether the field gains `server` or the page hint appends it).
- **Landing**: the two hint sites, plus the assertion in `apps/cli/test/remote-servers.test.ts` that already proves
  `mao approve … --server vps` reaches `web.approveAccess` — so only the wording is missing, not the plumbing.

### Order 2 — finding #6, `low`: one address paired under two names

- **Own**: `plugins/web-app/src/cli/servers.ts` (`addCommand`; refusals already live there) with `sameAddress` from
  `apps/cli/src/servers-config.ts`, which this session hoisted for exactly this reason.
- **Failing-first**: `apps/cli/test/remote-servers.test.ts`, a case that pairs one url twice: refused with the
  `--replace` advice and the name that already holds it, or listed with the duplicate marked — either is fine, silence
  is not (it is the state that makes the address hint in finding #3 ambiguous).
- **Landing**: one branch in `servers add` before it redeems the code, so a wasted one-use code costs nothing.

### Order 3 — finding #7, `low`: no action

`mao runs inspect` is absent while `tracing` is off, and both the group help and the refusal name the plugin and the
command that enables it. Left as evidence, not work.
