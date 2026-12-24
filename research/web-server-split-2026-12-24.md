# Should the web server be its own process, apart from the core? (2026-12-24)

Owner question, 2026-12-24: "(server without browser uses 70 MB less) btw should we split the web server from the core
one?" Workstream item bgxx, ask 2h9e3cer.

**Answer.** Do not split the page off. The step worth taking is a different one: a terminal opened in a project the
live server already serves should join that server instead of starting the terminal daemon (`notre server run`). That
leaves one process driving turns for that project. Whether to go on and merge the two processes completely stays gated
on the spike in [serve-backend-split-2026-12-18.md](serve-backend-split-2026-12-18.md).

Why not the split: the core grows by 36–48 MB when the page is first fetched, which is the most a split could plausibly
give back; even a minimal front process takes 19–32 MB; and a page load costs the core nearly the same work either way. Why the other step: a daemon with one project open takes
163–169 MB and is a second process that starts turns.

This is a recommendation, not a decision: the owner decides. Nothing was built for the product.

## Options

| Option                                                                         | What it gives                                             | What it costs                                                                                 | Verdict                |
| ------------------------------------------------------------------------------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------- |
| A. One process serves the page and drives turns (today)                        | Nothing to supervise, one address, one version            | About 4 MB at rest, 36–48 MB once a page was opened                                           | Keep                   |
| B. A small process serves the page in front of the core                        | The page's files stay reachable while the core restarts   | At least 19–32 MB, a second port owner, version and sign-in path; 0.7 ms on a typical request | Reject as default      |
| C1. A terminal joins the live server when that server has its project          | One turn driver for that project, no second runtime of it | M (estimate)                                                                                  | Recommend, first slice |
| C2. The core is the only long-lived process; web, terminal and MCP are clients | One turn driver per home                                  | XL (2026-12-18 estimate), gated on a spike                                                    | Decide after C1        |

B stays possible without us: the page and its connection use one address, so any reverse proxy can stand in front. A
gateway that also took over reading threads and streaming would be a different, larger option. It would need its own
access to the store, and nothing here measures it.

## What was measured

Host `emi-wsl`: Linux under WSL2, 12 threads, 20 GB memory, Node 24.22.3. Bundle of main `b70bf5d57e8`, started with
`notre serve --port 0 --no-hot --json` on a scratch home holding one 2 000-message thread. The host was shared: load was
10 to 25 during the runs, so read small time differences as noise. Memory is PSS. The front process is a 50-line
throwaway that sends `/assets/*` from disk and pipes all other bytes, so it is a lower bound for a real one.

Command: `node bench.mts <mem on|off, hop, pages direct|proxy, restart handover|corekill|proxykill, daemon>`. The scripts
and raw results are in the ignored `.tmp/megacook/2026-12-24/bench/` of the study's workspace.

### Memory

| State                                     | Page part on | Page part off  | Runs   |
| ----------------------------------------- | ------------ | -------------- | ------ |
| At rest                                   | 266–269 MB   | 264–265 MB     | 3 each |
| After one fetch of the page and its files | 302–317 MB   | does not apply | 3      |
| 20 connections watching the thread        | 240–339 MB   | 287–301 MB     | 3 each |
| One real browser page on the long thread  | 344–351 MB   | does not apply | 2      |
| 20 real browser pages                     | 279–365 MB   | does not apply | 2      |

| Other process                | PSS        |
| ---------------------------- | ---------- |
| Front process, at rest       | 19 MB      |
| Front process, 20 real pages | 31–32 MB   |
| Terminal daemon, no project  | 66 MB      |
| Terminal daemon, one project | 163–169 MB |

The low ends with 20 clients are runs where memory was collected just before the reading, so 20 clients cost less than the
spread between runs.

### Time

| Measure                                           | Direct           | Through one more hop |
| ------------------------------------------------- | ---------------- | -------------------- |
| Request `threads.get`, p50 / p99, n = 1000        | 1.68 / 4.99 ms   | 2.34 / 6.75 ms       |
| Streamed event, p50 / p99, n = 300                | 6.39 / 22.5 ms   | 6.55 / 22.7 ms       |
| Core processor time, first page load              | 2.14–2.25 s      | 2.03–2.13 s          |
| Core processor time, opening the long thread      | 0.77–0.85 s      | 0.73–0.76 s          |
| Core processor time, a second page on that thread | 1.24–1.43 s      | 0.99–1.21 s          |
| Core delay while a page loads, p99 (max)          | 46–60 ms (81 ms) | 49–55 ms (76 ms)     |
| Core processor time, 20 idle pages, per 5 s       | 0.75–1.79 s      | 0.79–0.94 s          |

Start to printed address: 2.9–3.3 s with the page part, 2.4–2.6 s without it. These two ran at the same time and only
the first also served pages, so the gap is approximate. The front process starts in under 0.1 s.

Sending the page's files elsewhere saved the core about 0.1 s of 2.2 s on a first load, over two runs per side on a busy
host: at most a small gain. The delay it causes in the core did not change. Whatever
the rest of the time goes to, it stays in the core in option B; it was not broken down further.

The front process in this test sent `/assets/*` only, and the core still loaded all files to send the page itself. So
the table does not show the memory a complete split would save. The 36–48 MB is the before and after of one fetch.

### Restarts and crashes

A real Chromium page was open and a built-in agent turn was waiting inside a shell command. One recorded run each, plus
one repeat of the first and the last row.

| Event                               | Address down | Page                                 | Agent turn                                    |
| ----------------------------------- | ------------ | ------------------------------------ | --------------------------------------------- |
| `notre serve --restart`             | 0.11–0.23 s  | reconnects in about 0.7 s, no reload | completes, command ran once                   |
| Core killed, started again          | 3.2 s        | reconnects after 7.0 s               | recovers and completes, command ran **twice** |
| Front process killed, started again | 0.19–0.23 s  | reconnects in 0.35–0.4 s             | not touched                                   |

A split adds the third row, a new way to fail. It leaves the first two as they are for the agent and for an open page,
whose connection drops with the core. A page opened during the 3.2 s of a core crash would load its frame and then
wait, where today the browser shows its own error (reasoned, not measured). How often the page part crashes the core
in real use is unknown.

Not measured: external agent CLIs across these events. Their keeper processes are covered by existing tests, read and
not run here (`plugins/agent-runtimes/test/keeper*.system.test.ts`, `apps/cli/test/serve-takeover.system.test.ts`).

## The known facts, checked

1. **"70 MB less without the browser part": not reproduced.** About 4 MB at rest, 36–48 MB after the first page. The page's
   files load on the first page request (`plugins/web-app/src/assets-source.ts`, `read`), so a server nobody opens does
   not pay for them. The original figure may come from another build or from hot reload; its command is unknown.
2. **Two processes drive turns: true.** The daemon starts its own runtime per project and only skips recovering runs
   while a server is live (`apps/cli/src/shared-server/projects.ts:307`). `78e78ef97278` stopped both starting the same
   turn; two drivers remain.
3. **Handover and keepers: true** for handover (measured above); keepers were read, not run.
4. **What a split adds on top of hot reload.** Plugin and page edits reload in place, with the process, the connections
   and the runs kept ([hot-reload.md](../docs/guide/hot-reload.md)). Core edits need a new process: 0.11–0.23 s without an
   address. A split would hide that gap for the page's files only; the live connection drops either way. The page's
   build already runs in its own process under hot reload (`apps/cli/src/hot-web.ts`).

## How others do it

1. opencode: one background service serves the API and the page; clients find or start it
   (`packages/cli/src/server-process.ts`, `packages/cli/src/services/web-ui.ts` at `8fbc3def1`; read in source).
   Terminals live in a separate process handed to the next server, the same idea as our keepers.
2. t3code: its server sends the page itself (`apps/server/src/http.ts` at `6c0626ae6`; read in source).
3. codex: one shared app server that desktop, mobile and terminal attach to
   (`codex-rs/app-server-daemon/README.md` at `a4f5ee36`; documented).
4. Transmission, tmux and Jenkins: the long-lived process owns the work and the interface is a client; the web interface
   is served by the owner in Transmission and Jenkins (from the council seats' memory, not looked up).

None of the three read in source or documents puts a page server in front of its core.

## Against our principles

1. **Everything is a plugin.** The page is already one (`web-app`); `notre plugins disable web-app` runs a server without it.
2. **Runs anywhere.** A worker or a single process cannot count on a second local process, so a split could only ever be
   a deployment choice. A reverse proxy already gives that choice.
3. **One concern, one system.** B adds a second listener, sign-in path and lifecycle. C1 stops running one project twice;
   C2 removes the second server.
4. **Never build for a use case nobody has.** Nobody runs a public installation with many viewers today.

## Cost and first slice

Sizes are estimates. B is M to L: listener and port ownership, sign-in and WebSocket pass-through, start and stop with
the core, a page and a core of different versions, service units, and tests for each. C2 is XL.

First slice, C1 (M). When a live server of this home has the terminal's project, with the same build and secret set,
the terminal attaches to it. The terminal already attaches by address and token
(`apps/cli/src/shared-server/thin-repl-attach.ts`), and the lock that names the live server exists
(`apps/cli/src/served.ts`, `heldLive`). Otherwise it uses the daemon as today. To settle in the slice:

1. The daemon gives each terminal its own shell environment (`SharedServerEnvironment` in
   `apps/cli/src/shared-server/projects.ts`); the server needs the same.
2. The server's record (`ServedAddress` in `apps/cli/src/served.ts`) names its build but no project and no secret set. It
   must carry both before a terminal may compare them.
3. A server that starts while a daemon already has the project must take it over, or the project has two drivers again.
   Both seats named this as the biggest risk: exactly one of the two may own a project at any moment, in both start
   orders.
4. The terminal must follow a server handover, as the page does.

It passes when, with the daemon started first and with the server started first, a terminal and a page on one project
show one turn-driving process at every moment, each turn accepted from either runs once, and that holds through a
handover and a crash during the takeover. The check counts what the commands did, not only turn starts: the repeated
command above would not show in a count of starts.

The memory saved is an estimate: close to the daemon's 163–169 MB when it holds only that project, because the server
already has the project loaded. What an attached terminal adds to the server was not measured. For other projects C1 saves nothing, and C2
would save at most the daemon's empty 66 MB, not its whole size.

C1 does not reach one driver per home: other projects still run in the daemon. If the owner wants that, C2 follows, with
spike S0.5 of the 2026-12-18 memo first.

Two smaller leads came out of the runs. Neither needs a split:

1. A built-in agent's command ran twice after a core crash. That touches the rule that jobs resume without repeating
   side effects, and wants its own look.
2. The 36–48 MB after the first page may be reducible by not keeping every file in memory. The cause is not proven.

## What would change this

1. The page part crashes or blocks the core in real use, shown by traces.
2. An installation serves many remote viewers, and sending files shows up in the core's processor time.
3. A measurement on another machine shows the page part costing more than about 100 MB.
4. The page must stay reachable through core restarts longer than a few seconds.
5. Page load is shown to stall agent turns, and a gateway that reads threads itself is shown to remove the stall.

## Council

Two rounds, two seats, read-only, on the text of this memo.

| Seat             | Round 1 | Round 2 |
| ---------------- | ------- | ------- |
| Astra (codex)    | 5       | 7       |
| Flash (opencode) | 4       | 6       |

Both seats said "do not split" in both rounds. Round 1 changed this memo: the first draft counted the daemon's whole
memory as saved, called an XL merge the smaller step, and said the split relieved the core of nothing. Both seats
proposed C1 in place of the spike as the first slice, and the code has the parts for it. Round 2 tightened the wording of
three numbers and the pass condition of C1; those edits were not scored again.
