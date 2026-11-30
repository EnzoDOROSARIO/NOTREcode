# QA report — remote web, this Mac against a `mao serve` on the Linux box (X29)

2026-11-30 06:35–08:00 UTC. Surface: **remote web** (a browser on this Mac against a server on the Linux box). Report only:
no product code changed.

**Build under test, both ends the same commit:** `main@origin` `59da5df8` (`feat(web-app): make a harnesses confirmation
name the plan it runs`).

- **Server** — `cachyos-x8664-alex` (x86_64, Linux). A fresh worktree `~/qa-x29` at `59da5df8`, `pnpm install
  --frozen-lockfile`, `node apps/cli/build.ts --no-binaries` (`dist/.source-commit 59da5df8fd30`). Scratch home
  `~/qa-x29/server-home`, scratch project `~/qa-x29/project`, `mao serve --host 100.117.188.61 --port 7396`. Port 7397
  was already held by another session's server, so it was left alone and 7396 used. `server.expose` was set to
  `["@default","@ui"]` (what `mao guide serve` tells you to do) and `server.tokens` to one token referencing
  `secret:REMOTE` (`server.expose`/`server.tokens` are installation config, no code changed).
- **Client** — this Mac (Apple Silicon), worktree `gx29-quality-remote-web` at the same `59da5df8`, Playwright
  **chromium 1.65.1** (headless, `hasTouch`/`isMobile` at 390×844) and Safari 26.5 (see Limits).
- **Model** — the scripted model (`MAOCODE_SCRIPTED_MODEL=~/qa-x29/turns.json`, three `Scratch reply N` turns), so no
  provider account and no tokens were spent.
- **Token** — `MAOCODE_SECRET_REMOTE`, one value minted for this session, never printed, deleted at cleanup.

**Isolation.** `~/.maocode` on this Mac was `Nov 29 23:11` before and `Nov 29 23:11` after, untouched; the live `:7340`
server was never contacted; the only Mac process left is a `bun … mao.mjs serve --port 0` from another executor's scratch
session (pid 35801, not mine, present before this session and after it). On the Linux box `~/.maocode` was never read or
written by the session; the worktree `~/qa-x29`, its home, project, log and token file are deleted, `git worktree remove
--force ~/qa-x29` left the main checkout at `d2c29ff2` untouched, and port 7396 is free again. Only processes I started
were stopped (the `mao serve` pid from `~/qa-x29/serve.pid`, `safaridriver -p 4445`); the other session's `:7397` server
was left running. Safari was opened once by `open -a Safari <link>` and is still open; no window automation succeeded
(see Limits).

**How the surface was driven.** Two halves, both against the same server:

1. **The served page** — `http://100.117.188.61:7396/`, the app `mao serve` builds and serves itself
   (`<meta name="maocode-served">`, 4 155 B `index.html`, 200). Driven in Chromium at 1280×800 and 390×844 by Playwright:
   sign-in page, access request → approval, login link, first thread and turn, two plugin panels, a reconnect cycle, the
   wrong-code error, the Access requests panel, the bell. Every page collected console `error`/`warning`, `pageerror`,
   `requestfailed` and responses ≥ 400.
2. **The repo's app wired to that transport** — `node verification/src/scratch/main.ts shot --url
   http://100.117.188.61:7396 --token secret:REMOTE …` (verify-maocode §3): Vite serves this checkout's app on loopback
   with `maocode-ws`/`maocode-token` injected, so the four cells of one fixture are comparable. Files under
   `.tmp/qa-x-remote-web-shots/` (machine-local, gitignored).

## Blockers / Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status — owning file, failing test |
| - | ---- | --------------------------------- | ------------------- | -------- | ---------------------------------- |
| 1 | served page → bell → a pending sign-in request → **Approve** | `ActionNotAllowed: This notification action is not available to this caller. — Refresh the inbox; use an action currently offered to you, or open the source directly.` The row still reads `Needs you`, the request stays pending (`mao web requests` still lists `attract-vehicle`), and the button is still drawn (`26-notifications-approved.png`). | The owner's own browser approves the browser that is waiting, from the bell the docs call "the quicker path to the same decision". If this caller may not, the bell does not offer the button. | **blocker** | open — `plugins/inbox/src/center/actions.ts:142` refuses when the caller grant lacks the action's target (`web.approveAccess` is `@admin`, `packages/runtime/src/exposure.ts:428`), while `plugins/web-app/src/notification.ts:31` declares `actions: decisions` unconditionally and the inbox renders every declared action. Failing test: `plugins/inbox/test/notifications.test.ts` — a caller whose grant lacks the target operation must not receive the action (or the served page must carry it). |
| 2 | served page → palette → **Open Access requests** | `OperationDenied: web.accessRequests is not exposed by this server — Add web.accessRequests to server.expose with ``mao config set server.expose '["@default","web.accessRequests"]'``, or call it in-process.` — and, in the same panel, `Nobody is waiting to sign in.` while three requests were pending (`23-access-requests-panel.png`). The panel polls the same refused call every 2 s. | Either the panel lists the pending requests, or it says the one thing that works (`mao web requests` / `mao approve <code>` on the server). It never shows a denial and an empty state at once, and never prints a `server.expose` value that drops `@ui` — following that hint takes every UI operation off the served page. | **high** | open — `apps/web/src/web/views/islands/access-component.ts:157` (empty state rendered from `requests.length === 0` whatever `model.error` says) and the denial hint built for a page caller in `packages/runtime/src/exposure.ts` (the same class as the day-review finding "hint names a key the registry does not know"). Failing test: `apps/web/test/served-ui.access.system.test.ts` — a served page whose session is not `@admin` draws the CLI instruction and no empty state. |
| 3 | `POST /web/request`, then the command the waiting page prints | the page, and `web.requestAccess`'s own answer, give `approveCommand: "mao approve <match-code>"` with `otherHome: true`; run as printed on the server: `error: no pending sign-in request travel-card` / `hint: List them with ``mao web requests``, then pass the id or the two-word match code the waiting page shows; a request expires five minutes after it is made.` (exit 1). The server's log line for the same request prints the form that works: `sign-in request from qa-x29-mac at 100.107.228.50, match travel-card (expires 07:41): approve with ``MAOCODE_HOME=/home/astahmer/qa-x29/server-home mao approve travel-card```. | The command the waiting page offers the owner works when pasted, as the server's own log line does — especially since the page already sets `otherHome` and says "run the command as the user and home that run this server". | **high** | open — the page's `approveCommand` builder in `plugins/web-app/src/plugin.ts` (`web.requestAccess`/`requestStatus`), next to `otherHome`; the waiting page's `commandText` style in `apps/web/src/web/login/login-page.ts` still expects "a long `MAOCODE_HOME`" to wrap, so the prefix was intended. Failing test: `plugins/web-app/test/access-request.test.ts` — on a non-default home the command starts with `MAOCODE_HOME=<home>`. |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status — owning file, failing test |
| - | ---- | --------------------------------- | ------------------- | -------- | ---------------------------------- |
| 4 | served page → palette → **Open Activity** | three of seven kinds are withheld on the owner's own page: `decision: withheld — Kind decision entries name other participants' operations and carry no participant of their own, so a restricted caller cannot prove one is its own. Ask an admin, or run ``mao activity`` on the host.` / `trace: withheld — Your caller grant does not include traces.list, the read kind trace needs.` / `session: withheld — Your caller grant does not include server.history, the read kind session needs.` (`15-activity-desktop.png`) | reading the installation's own activity from the installation's own served page, or one sentence naming the CLI instead of three "withheld" paragraphs. | medium | open — `@ui` exposure for `traces.list`/`server.history` (`packages/runtime/src/exposure.ts`) against `plugins/activity`'s kinds. Failing test: `plugins/activity/test/kinds.test.ts` — the served page's grant renders the session's own kinds. |
| 5 | served page → **New thread** → first message | the thread is filed with no project: `mao threads list --json` → `"project": null`, the sidebar groups it under `No project`, and `POST /invoke/projects.list` answers `403 {"_tag":"OperationDenied","operationId":"projects.list","reason":"projects.list is not exposed by this server"}` — `projects.list` is in neither `@default` nor `@ui`, and nothing in `apps/web/src` calls it. | a thread started from a remote browser runs where the server runs (`runtime.info` reports `"project": "/home/astahmer/qa-x29/project"`), so the agent has a workspace instead of a project-less thread. | medium | open, not remote-only — `apps/web/src/web/shell/thread/thread-view-part.ts:279` calls `threadsCreate` with `{ title }` alone; that file is W-batch territory, reported here for its owner. Failing test: `apps/web/test/thread-project.test.ts` — a new thread from the web carries the runtime's project. |
| 6 | live page, far server killed, then restarted | `#connection` data-status: `connected → reconnecting` at +6 s, still `reconnecting` at +30 s, text `reconnecting`, title `Connection reconnecting`; console fills with `WebSocket connection to 'ws://100.117.188.61:7396/' failed: Error in connection establishment: net::ERR_CONNECTION_REFUSED` (18 in the 60 s window). Restarted, the page returns `connected` on its own, at +10 s (`18-server-gone-desktop.png`, `19-server-back-desktop.png`). | a strip that says the far server is gone and what to check (`mao serve` on that host, the tunnel), not one word shared with a slow network; the recovery itself is right. | medium | open — `apps/web/src/web/shell/connection-notice.ts` (W-batch) and the transport's reconnect State in `packages/transport`. Failing test: `apps/web/test/connection-notice.test.ts` — a refused connection names the host and its next step after the first failed attempt. |
| 7 | 390×844, any thread | the tab strip clips its last tab mid-word — `Menu Threads × Usage × Trac` — with no fade, arrow or scroll hint; measured `NAV scrollWidth 834 / clientWidth 334`, and `documentElement.scrollWidth === clientWidth === 390` (`remote-thread-timeline-phone.png`, `17-phone-activity.png`). | a strip whose overflow is visible as overflow, or a last tab that is not sliced through its label. | low | open — the phone tab strip in `apps/web/src/web/shell/**` (W-batch). Failing test: `apps/web/test/phone-tab-strip.test.ts` — no visible tab is clipped without an overflow affordance. |
| 8 | served page → `not-a-real-code` → **Sign in** | `this login link is not valid — It may have already been used, or expired after ten minutes. Run ``mao web login`` for a fresh one-use link.` (HTTP 401 on `/web/login`) | a recovery step the reader can take: `mao web login` is the owner's command on the server, which a remote visitor cannot run. | low | open — `apps/web/src/web/login/login-page.ts` (the link refusal's hint). Failing test: `apps/web/test/login-page.test.ts` — a rejected link on a remote origin asks the owner, not the visitor, for a fresh link. |
| 9 | served page → new thread, first paint | the onboarding card reads `Use the CLI logins already on this machine` / `5 CLI logins found on this machine.` — the five are the **server's** (`~/.claude`, `~/.codex`, `~/.config/opencode`, `~/.copilot` exist there), while the reader sits at another machine's browser (`remote-first-thread-desktop.png`). | the card names which machine it means once the page is not loopback. | low | open — the setup card in `apps/web/src/web/views/islands/**` (W-batch). Failing test: `apps/web/test/setup-card.test.ts` — off loopback, the card names the host it inspects. |
| 10 | `mao web requests` vs the server log, same request | the CLI prints `expires 2026-11-30T06:59:55.307Z`; the log prints `expires 07:59` for it (local time, same moment). The page promises "a request expires five minutes after it is made". | one timestamp shape between the two owner screens, or a `Z` and the local time labelled as such. | low | open — `apps/cli/src/commands/web.ts`'s table against `plugins/web-app`'s log line. Failing test: `apps/cli/test/web-requests.test.ts` — the printed expiry matches the log's for the same request. |
| 11 | this order's own `Own:` line | the order owns `plans/work/quality-x-remote-web.md` only, while the batch rules require "a row in `plans/work/README.md`" for a new `plans/work` file; the row was added, as `dogfood-r29` and `dogfood-v28` did. | an `Own:` that names `plans/work/README.md` for every `plans/work` order. | low | open — the order template, not the code. |

Nothing here is downgraded, ranked worst first; the cheapest real fixes are #3 (one string plus `otherHome`) and #9.

## Checked and NOT a problem

- **The access-request flow works end to end.** `POST /web/request` → `{requestId, matchCode: "fury-cram", host,
  expiresAt, approveCommand, otherHome: true}`; `mao approve fury-cram` on the right home → `approved NNGA3-R6KPX: the
  browser signs in as local on its next poll.`; `POST /web/request/status` → `{_tag: "Approved", sessionId, participant:
  {id: "local", kind: "human"}, expiresAt}`. In a browser the page goes from `Waiting for the owner…` to the connected
  app **1 319 ms** after the approval, with `POST /web/request/status` polled every 2 s and nothing else on the wire.
- **Approving by the listed id works too**: `mao approve ZA18D-J6AQ7` → `approved ZA18D-J6AQ7 …` (the page shows the
  match code, `mao web requests` shows id + match code, so the owner has two handles and both are accepted).
- **The sign-in link is the fastest path**: `mao web login --json` → `http://100.117.188.61:7396/#login=<code>`, opened →
  connected in **330 ms**, no console traffic, one session landed at `/?panel=p1&view=thread`.
- **The first message from a remote browser answers.** `first message from the remote web` → thread
  `92a4d167-…`, `Model scripted/default`, `Scratch reply 1: the scripted model answered without spending a token.`, a
  `completed · agent.turn · 273 ms` run in the Runs panel, and four empty evidence arrays (console, pageerror,
  requestfailed, ≥ 400) on the whole pass. `share as draft`, the plan row and the Reply composer all render.
- **Two plugin panels work over the transport**: Runs (`Filter runs`, one completed `agent.turn`) and Activity (rows,
  since/level/kinds chips). The palette lists 38 panel rows at 1280 and works on a phone too.
- **Reconnect recovers on its own** once the far server is back (≤10 s), with the page state (open thread, panels, tab
  strip) intact — the strip's wording is #6, not the recovery.
- **The light and dark cells both render.** `web.theme {"mode":"dark","name":"default"}` set on the server is what the
  served page and the wired app both draw; the served sign-in page follows `prefers-color-scheme` and is legible in dark
  at 390 (`22-login-phone-dark.png`). No light-on-light text at either width.
- **44 px targets.** Zero undersized controls on the served sign-in page at 390 (2 inputs + 2 buttons, all 44 px, 36 px
  on desktop by design) and zero on the Activity panel at 390 (`UNDERSIZED=[]`).
- **No horizontal overflow.** `documentElement.scrollWidth === clientWidth` at 390 on the first-run page, a thread, the
  Activity panel and the sign-in page (390×844); the one clipped element is the tab strip's own scroller (#7).
- **Cancel from the waiting page works**: `Ask for a link instead` returns to the two-field sign-in form.
- **The served page's transport wiring is right**: the app `mao serve` serves is the full app (not a stub), and
  `--url <transport> --token secret:REMOTE` reaches it through the injected meta tags without a session cookie.

## What worked (do not regress)

1. `mao serve --host <tailnet-ip> --port 7396` printed `http://…` / `ws://…` / `web UI: … — sign in with: mao web login`,
   and the page it serves is the real app.
2. `POST /web/request` → approve → `POST /web/request/status` → session, in any of three handles (match code, listed id,
   request id), and the page adopts the session by itself (`location.reload` after `AdoptSession`).
3. `mao web login` link → connected in 330 ms.
4. First thread + scripted turn over the remote transport, 273 ms run, zero console errors.
5. Runs and Activity panels over the transport; the palette on desktop and phone.
6. Reconnect after a full server restart, page state intact.
7. `shot --url <transport> --token secret:REMOTE` produced the comparable pair (`remote-thread-timeline-*`,
   `remote-thread-dark-*`) without ever printing the token.

## Open question I could not settle

Whether `ActionNotAllowed` on the bell (#1) is the *intended* answer for a served page and the bug is only that the
button is drawn and that no working instruction replaces it — or whether a browser session adopted by the owner should
carry `@admin` for its own installation. The check that would decide it: `plugins/web-app/test/served-ui.access.system.test.ts`
passes with the owner's `secret:SERVER_OWNER` token, so the operator path is covered and only the *cookie* session is
refused; a test that signs in through `POST /web/request` instead of the token is the one missing.

## Evidence

Shots live in `.tmp/qa-x-remote-web-shots/` (gitignored, machine-local). Metadata per file: viewport, scheme, seed,
action path, the settled wait, the commit.

| File | Viewport | Scheme / theme | Action path (waited on) | commit |
| ---- | -------- | -------------- | ----------------------- | ------ |
| `00-served-first-paint.png` | 1280×800 | light / system | `http://…:7396/` first paint (Request access visible) | 59da5df8 |
| `01-access-requested-desktop.png` | 1280×800 | light | fill name → Request access (waiting text) | 59da5df8 |
| `03-access-waiting-desktop.png` | 1280×800 | light | same, captured on the waiting page | 59da5df8 |
| `05-after-approval.png` | 1280×800 | light | approval via ssh → `#connection[data-status=connected]` | 59da5df8 |
| `10-first-run-desktop.png` | 1280×800 | light | signed in, `/?panel=p1&view=thread` | 59da5df8 |
| `11-first-thread-desktop.png` | 1280×800 | light | composer fill + Enter → `Scratch reply 1` visible | 59da5df8 |
| `12-link-signin-desktop.png` | 1280×800 | light | `#login=<code>` → connected | 59da5df8 |
| `13-palette-desktop.png` | 1280×800 | light | ⌘K (Actions / 38 panel rows) | 59da5df8 |
| `14-runs-desktop.png`, `15-activity-desktop.png` | 1280×800 | light | palette → Open Runs / Open Activity | 59da5df8 |
| `16-phone-home.png`, `17-phone-activity.png` | 390×844 touch | light | same session at 390 | 59da5df8 |
| `18-server-gone-desktop.png`, `19-server-back-desktop.png`, `20-after-restart-desktop.png` | 1280×800 | light | kill the far `mao serve`, restart it | 59da5df8 |
| `21-wrong-code-desktop.png` | 1280×800 | light | `not-a-real-code` → Sign in | 59da5df8 |
| `22-login-phone-dark.png`, `22-login-phone-light.png`, `22-login-desktop-dark.png` | 390×844, 1280×800 | dark, light | served sign-in page only | 59da5df8 |
| `23-access-requests-panel.png` | 1280×800 | dark | palette → Open Access requests | 59da5df8 |
| `25-notifications-panel.png`, `26-notifications-approved.png` | 1280×800 | dark | palette → Open Notifications (3 pending) → Approve | 59da5df8 |
| `remote-thread-timeline-{desktop,phone}.png`, `remote-thread-dark-{desktop,phone}.png` | 1280×800, 390×844 | light, dark | `shot --url … --token secret:REMOTE --at '/?thread=92a4d167-…' --expect "Scratch reply 1"` | 59da5df8 |
| `remote-first-thread-{desktop,phone-failed}.png` | 1280×800, 390×844 | light | first attempt with `--expect "first message from the remote web"`: the phone's sidebar row is elided to `first message from the rem…`, so the wait timed out — a driver mistake, kept as the one failed capture | 59da5df8 |

Timings are observations from one run each, not benchmark numbers: link sign-in 330 ms, approval → connected 1 319 ms,
reconnect ≤10 s after the server returned, scripted turn 273 ms (server-side run duration).

## Limits

1. **Safari is a gap, not a pass.** Safari 26.5 is installed, `safaridriver --version` answers, but `POST /session` refuses
   with `You must enable 'Allow remote automation' in the Developer section of Safari Settings to control Safari via
   WebDriver.`; AppleScript control of Safari timed out at the automation-permission prompt, and `screencapture` answered
   `could not create image from display` (no Screen Recording grant). The link was opened in Safari by `open -a Safari`,
   so the page did render there, but nothing on screen was captured. A person with `Allow remote automation` on can run
   the same four cells in minutes.
2. **A real phone is not emulation.** IME/autocorrect, a finger's hit testing, the software keyboard over the composer and
   pull-to-refresh are untested; the 390 pass is Chromium with `hasTouch`/`isMobile`.
3. **Keyboard-only use was not driven** on the served page (the palette's ⌘K was, but not a full tab/escape pass).
4. **The waiting page at 390** with the approve command was captured only at 1280.
5. **One server, one account state.** No guest/invite path, no second participant, no `server.expose` other than
   `["@default","@ui"]`, no token in `@admin`.
6. **Timing under a shared machine:** the Linux box also runs another session's `:7397` server and this Mac runs another
   executor's scratch instance, so boot numbers here are unstable by design and are not quoted as measurements.

## Session row for `references/last-sessions.md` (the lead copies it)

```
| 2026-11-30 | remote web | macOS → Linux | `plans/work/quality-x-remote-web.md` | the served page's owner cannot approve a waiting browser from any browser surface (bell → `ActionNotAllowed`, Access requests panel → `OperationDenied` plus a false empty state), and the CLI command the waiting page prints (`mao approve <code>`) cannot work on a non-default home, unlike the server's own log line; Activity withholds three kinds from the page's own session, web-created threads have no project, and 390 clips the last tab mid-word | none yet (report only) |
```

## Fixes

None: this order is report-only. Findings #1–#10 are open with their owning file and the failing test to write; #1 and #3
are the two that close the sign-in flow (the bell's decision and the command the page prints).
