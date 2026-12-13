# QA report — web (Firefox), macOS: a served app at 1280×800 and 390×844 (E30)

Session: 2026-11-30, macOS (this Mac, arm64), the repo-pinned Playwright Firefox 159.0 (`firefox v1572`).
Build under test: `main@origin` = `1ce0d2b2` (`test(transport): prove the app and its flow control on Bun and in workerd`),
built once with `node apps/cli/build.ts --no-binaries` (`dist/.source-commit` = `1ce0d2b2d497`).

Surface: **web, served** (`notre serve`, not the Vite dev entry). Host: macOS. Browser: **real Firefox**, not `shot`
(`verification/src/scratch/main.ts shot` drives Chromium and is light-only by construction, so none of these captures
come from it).

Isolation proof: scratch home `/tmp/qa-e30/home`, `HOME=/tmp/qa-e30/user`, project `/tmp/qa-e30/project`, port `7398`
(checked free before the run). `~/.notrecode` was not read or written; the live servers on this Mac (`notre.mjs serve --port 0`
pid 35801) were never contacted. Teardown is recorded at the end.

## Fixture recipe (reproduce exactly)

```sh
# 1. build once for this revision (no binaries): embeds the web UI in the bundle
node apps/cli/build.ts --no-binaries          # dist/notre.mjs, .source-commit 1ce0d2b2d497

# 2. a sealed home, project and HOME; no provider key, no ~/.notrecode, no adopted CLI login
mkdir -p /tmp/qa-e30/{home,user,project,logs}
printf '# qa project\n' > /tmp/qa-e30/project/README.md
# scripted turns, 4 then 40 (a turn is consumed per model call; restarting keeps the home and its threads)
node -e 'const t=Array.from({length:40},(_,i)=>({text:[`Scratch reply ${i+1}: the scripted model answered without spending a token.`],usage:{inputTokens:12,outputTokens:14}}));require("fs").writeFileSync("/tmp/qa-e30/turns.json",JSON.stringify(t,null,2))'

# 3. the served app, in a detached tmux session (nothing here is a live profile)
tmux -L qa-e30 -f /dev/null new-session -d -s serve -x 120 -y 40 \
  "cd /tmp/qa-e30/project && env HOME=/tmp/qa-e30/user NOTRECODE_HOME=/tmp/qa-e30/home \
   NOTRECODE_SCRIPTED_MODEL=/tmp/qa-e30/turns.json NOTRECODE_OPEN=0 NO_COLOR=1 CI=1 \
   node <repo>/apps/cli/dist/notre.mjs serve --port 7398 2>&1 | tee -a /tmp/qa-e30/logs/serve.log"
# it prints: http://127.0.0.1:7398 and `web UI: http://127.0.0.1:7398/#login=<code>  (one use, expires …)`

# 4. one-use links, minted per cell (a link works once, so one per browser context)
HOME=/tmp/qa-e30/user NOTRECODE_HOME=/tmp/qa-e30/home node <repo>/apps/cli/dist/notre.mjs web login --json \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).link))'
```

Driven with a Playwright script (`firefox.launch()`, one context per cell,
`{ viewport: {width, height}, reducedMotion: 'reduce' }`): open the minted link, wait for
`#connection[data-status="connected"]`, then act. Every page collected the four evidence streams (console
`error`/`warning`, `pageerror`, `requestfailed`, responses ≥ 400). Light/dark is installation state:
`notre config set web.theme '{"mode":"dark","name":"default"}'` (and `{"mode":"system","name":"default"}` back), read at
connect, so one instance covers every cell of the signed-in app. The login page has no transport yet, so it paints the
scheme this browser painted last (`apps/web/src/web/theme.ts`, `PageTheme.apply(PageTheme.stored())` in
`apps/web/src/web/entry.ts`), which is `system` on a fresh context: a dark login cell needs
`colorScheme: 'dark'` in that context's options, beside `reducedMotion`. This run set no `colorScheme`, so every
login-page cell here is light; the four `05`–`08-phone-dark-*` captures it first recorded were the light ones
byte-for-byte and have been dropped rather than kept under a dark name.

Failure cells needed a failing model, so the instance was restarted twice with a different `NOTRECODE_SCRIPTED_MODEL`
(`turns-fail.json`: `[{ "fail": "auth" }] × 20`; `overloaded` was also tried first and is retried transparently, so it
never reached the page as a failure). The home, its threads and its links survived each restart.

## Evidence

| File                                                                                                 | Viewport, pixels  | Scheme / `web.theme`     | Seed                | Action path                                                      | Waited on                                |
| ---------------------------------------------------------------------------------------------------- | ----------------- | ------------------------ | ------------------- | ---------------------------------------------------------------- | ---------------------------------------- |
| `01-desktop-light-signed-in.png`                                                                     | 1280×800          | light / system           | scripted, 40 turns  | open a fresh `#login=` link                                      | `#connection[data-status="connected"]`   |
| `02-desktop-light-first-turn.png`                                                                    | 1280×800          | light / system           | same                | fill `#message-draft` "first turn from Firefox", Enter           | agent text `Scratch reply`               |
| `04-desktop-light-wake-menu.png`                                                                     | 1280×800          | light / system           | same                | focus `#wake-button`, Enter                                      | `aria-expanded="true"`, `[role="menu"]`  |
| `09-desktop-light-wake-keyboard.png`                                                                 | 1280×800          | light / system           | same                | Tab walk from `#message-draft`; Escape on item, Escape on button | 250 ms per key                           |
| `01-desktop-dark-signed-in.png` / `02-desktop-dark-first-turn.png` / `04-desktop-dark-wake-menu.png` | 1280×800          | dark / `{"mode":"dark"}` | same                | the same three steps in a fresh context                          | as above                                 |
| `01-phone-light-signed-in.png` / `02-phone-light-first-turn.png` / `04-phone-light-wake-menu.png`    | 390×844           | light / system           | same                | sign in, first turn, wake menu clicked                           | as above                                 |
| `01-phone-dark-…` / `02-phone-dark-…` / `04-phone-dark-…`                                            | 390×844           | dark / `{"mode":"dark"}` | same                | the same three steps                                             | as above                                 |
| `05-desktop-light-used-link-refused.png`                                                             | 1280×800          | light                    | a consumed link     | open the used link                                               | `#login` visible                         |
| `06-desktop-light-pasted-code-refused.png`                                                           | 1280×800          | light                    | same                | paste the same code in `#login-code`, click `#login-submit`      | 2 s                                      |
| `07-desktop-light-access-request-waiting.png`                                                        | 1280×800          | light                    | same                | name `qa-firefox`, click `#login-request`                        | `#login-waiting` visible                 |
| `08-desktop-light-copy-clicked.png`                                                                  | 1280×800          | light                    | same                | click `#login-copy-command`                                      | button label `Copied`                    |
| `05-`/`06-`/`07-`/`08-phone-light-*.png`                                                             | 390×844           | light                    | same                | the same four steps                                              | as above                                 |
| `10-desktop-light-recovered-after-approval.png`                                                      | 1280×800          | light                    | same                | approve the match code on the CLI while the page polls           | `#connection[data-status="connected"]`   |
| `11-desktop-light-auth-failed-run.png`, `11-phone-light-failed-run.png`                              | 1280×800, 390×844 | light                    | `fail: "auth"` × 20 | fill composer, Enter, wait 20 s                                  | 20 s, then read the row and the composer |
| `12-phone-light-header.png`                                                                          | 390×844           | light                    | scripted            | open the page, measure the tab strip                             | connected                                |
| `13-phone-light-thread-header.png`                                                                   | 390×844           | light                    | scripted            | open `?thread=<id>` directly                                     | `#model-chip` attached                   |

No `03-*-starter-unsent.png`: the starter rows never render on a served page (finding 2), so that cell could not be
captured. That is the finding, not a gap in the capture.

## Blockers / Major

| #   | Step                                                                                           | What happened (verbatim, trimmed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | What a user expects                                                                                                                                                                   | Severity                                                                           | Status |
| --- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------ |
| 1   | At 1280, sign in, click `#message-draft`, press Tab 40 times                                   | Focus alternates `BODY` ↔ `#message-draft` only; the rail (`wb-tab-p2`), the header (`Notifications`, `Pair WebMCP`, `Theme: …`, `Settings`) and the sidebar (`thread-search`, `thread-sort`, `new-thread`) are never focused, though `document.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')` filtered to `tabIndex >= 0` and a non-zero box lists every one of them. The same walk in Chromium visits `wb-tab-p2`, `Notifications`, `Pair WebMCP`, `theme-switch`, `open-settings`, `thread-search`, `thread-sort` in order. `#wake-button` is never reached (walked at 1280; the 390 walk was not repeated).                                                                                                                                                                                                                | Tab moves through the whole shell, so every control can be reached without a mouse                                                                                                    | blocker (keyboard-only use in Firefox)                                             | open   |
| 2   | Served home, empty thread at 1280 and at 390 (any cell)                                        | `[data-part="starters"] button` count `0`; `#onboarding` count `0`. The empty page is a blank panel with one "Start a new thread" field. Source: `showStarters: !viewer.served && model.onboarding.placed > 0 && !model.onboarding.visible` (`apps/web/src/web/shell/shell-view.ts:221`) and `showsOnboarding = options.threadId === '' && !options.served` (`apps/web/src/web/empty-actions.ts:37`). VISION row 14 is `✓`: "An empty thread offers three starter tasks for the current project. Picking one puts it in the composer without sending it."                                                                                                                                                                                                                                                                                                 | An empty thread on the served app (the only way to reach the browser UI from a phone or another machine) offers the same three starter tasks, and the first-run card, as the dev page | high                                                                               | open   |
| 3   | Sign in, send a turn the model fails (`auth`), wait 20 s                                       | Alert: `ModelError: scripted rejected the credentials (InvalidKey) — Check the secret the scripted account references in models.accounts.`; the top-right chip reads `Failed`, but the sidebar row still reads `a turn that fails running now` and the composer still holds `Attach files` (`disabled`) plus `Stop` (`enabled`). No `Retry`/`Resume` button anywhere (`getByRole('button', { name: /retry\|again/i })` → `[]`). A reload clears it: row `settle probe now`, composer `send` back. As far as I could trace it: `runStateOf` in `apps/web/src/web/views/thread-list-component.ts:132` treats every event but `TurnFinished` as `running`, and the thread view's `busy` only falls on `TurnFinished`/`Interrupted`/`Failed` (`apps/web/src/web/shell/thread/thread-view-part.ts:469,645`) — a failed run delivers none of those to the page. | A failed turn ends: the row stops saying it is running, the composer offers Send again, and there is one action to retry                                                              | high                                                                               | open   |
| 4   | Send a first message in an empty thread at 1280: it answers, then in the same thread press Tab | The first Tab after the composer lands on `BODY` (focus leaves the document), and the next one returns to `#message-draft`, forever. Long threads and short ones alike; the same at 390.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Tab continues into the transcript, the header and the composer's own buttons                                                                                                          | blocker (same root as 1, kept separate because it is the path a person hits first) | open   |

## Minor

| #   | Step                                                                                                                            | What happened (verbatim, trimmed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | What a user expects                                                            | Severity | Status |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------- | ------ |
| 5   | Open the wake menu with the keyboard, then press Escape while the button itself has focus                                       | `aria-expanded` stays `"true"`, `[role="menu"]` count stays `1`: nothing happens. The panel listens only on itself (`h.div … .on('keydown', … Escape …)` in `apps/web/src/web/views/wake-menu-component.ts`), and opening with Enter leaves focus on the button.                                                                                                                                                                                                                                                                                                                                                                                                                                      | Escape closes the menu I just opened, from wherever focus is                   | medium   | open   |
| 6   | With the menu open, Tab from `#wake-30m`                                                                                        | `#wake-30m` → `#wake-2h` → `#wake-pr` → `#open-palette` (the header button _behind_ the menu) → two invisible `Share as draft` buttons. Focus is not trapped in the open menu. ArrowDown on `#wake-30m` does nothing (the items are `role="menuitem"`).                                                                                                                                                                                                                                                                                                                                                                                                                                               | Focus stays inside the open menu until it closes; arrows move between items    | medium   | open   |
| 7   | Escape on a menu item (the menu closes correctly)                                                                               | Focus lands on `BODY` (`document.activeElement` = body, label carried by the whole page). It does not return to `#wake-button`, which cannot be reached by Tab either (finding 1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Closing the menu puts focus back on the button that opened it                  | medium   | open   |
| 8   | Sign in on a link, request access, click Copy, then paste the copied text into a shell on the server that is not `~/.notrecode` | The page shows and copies `notre approve task-bargain`. Run as copied: `error: no pending sign-in request task-bargain` / `hint: List them with \`notre web requests\` …`. The same command with the home prefix works: `approved 01N1B-7JKKY: the browser signs in as local on its next poll.`The server's own log prints the working form:`approve with \`NOTRECODE_HOME=/tmp/qa-e30/home notre approve daring-rare\``. The page already knows it is on another home (`#login-other-home`renders "This server uses its own notrecode home: …"). Owner: the`approveCommand` the server hands the page (`plugins/web-app/src/plugin.ts`) and its rendering in `apps/web/src/web/login/login-page.ts`. | The one command the page tells me to copy is the one that works on this server | medium   | open   |
| 9   | The failed-turn cell above                                                                                                      | The alert is an internal class name plus a config key: `ModelError: scripted rejected the credentials (InvalidKey) — Check the secret the scripted account references in models.accounts.` To be fair, the same-shape message for an exhausted script is friendlier (`… Retry the turn; if it keeps failing, configure a fallback chain …`).                                                                                                                                                                                                                                                                                                                                                          | One plain sentence naming what to do next, with a retry action beside it       | low      | open   |
| 10  | Login page at 1280, measure the buttons inside the waiting panel                                                                | `#login-copy-command` and `#login-cancel` are 28 px tall; at 390 the same two are 44 px (`phoneTargets`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Targets that stay comfortable at any width                                     | low      | open   |
| 11  | Open `?thread=<id>` at 390 and shoot the first paint                                                                            | The thread header draws its placeholders as plain text and clipped at the left edge: `ing...  Loading...  Loading...` (`13-phone-light-thread-header.png`). It settles, but on a slow connect the header reads as broken for the seconds it lasts.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | A placeholder that reads as loading without pretending to be text              | low      | open   |

Finding 1 and 4 are one root with two user-visible faces; if the list has to shrink, merge 4 into 1 and drop 10.

## Checked and NOT a problem

- **Page overflow.** `document.scrollingElement.scrollWidth === clientWidth` in every cell: 1280/1280 at 1280×800, 390/390 at
  390×844, with and without the wake menu open, before and after a turn.
- **Touch targets at 390.** `smallTargets` (visible `button, a[href], [role="menuitem"]` under 44 px) is `[]` on the app
  in both schemes, on the login page, and with the wake menu open.
- **The wake menu fits a phone.** Box `x=8, width=374` inside a 390 px viewport; both items and the PR field are visible.
- **The phone tab strip does not clip.** It is a `nav` with `overflow-x: auto`: `scrollWidth 570` against
  `clientWidth 382` at 390, so the last close button is reachable by scrolling, not cut off.
- **The `Loading…` rows** seen in two early shots are transient header placeholders: 15 s and 35 s later the same page has
  none, and the console, page errors and failed requests are all empty.
- **Console/network.** Every cell produced four empty evidence arrays except the refused-link cells, which contain
  exactly the two deliberate `401 http://127.0.0.1:7398/web/login` responses of a refused link, and nothing else.
- **Light and dark both paint.** The signed-in dark cells (`01`, `02`, `04` at both widths) read `Theme: Dark` and paint
  the dark token set; no light-on-light text was found in them. The login-page cells are light only: that page has no
  transport yet, so it paints the browser's own scheme, and this run's contexts asked for none (the recipe above says
  how a later run gets dark login cells).
- **Clipboard.** After clicking Copy in Firefox, `navigator.clipboard.readText()` returns exactly
  `notre approve shrug-cliff` (phone) / `notre approve daring-rare` (desktop), and the label flips to `Copied`. (Reading the
  clipboard _before_ any click hangs forever in Firefox — that was my driver, not the page.)
- **The recovery path is complete.** A refused link, `Request access`, an approval on the CLI
  (`approved 01N1B-7JKKY`) and the waiting page becomes the signed-in app in 2.3 s without a reload of its own.

## What worked (do not regress)

1. `notre serve` mints its own owner token on loopback and prints a working one-use link; opening it signs the page in
   with no intermediate screen, at both widths and both schemes.
2. A used link is refused in the user's words, with the way out attached: `this login link is not valid — It may have
   already been used, or expired after ten minutes. Run \`notre web login\` for a fresh one-use link.` (identical whether
   the code arrives in the fragment or is pasted into the field).
3. The first scripted turn answers in every cell (8 cells: 1280 and 390 × light and dark × empty and existing threads),
   with the model row (`Model scripted/default`) and the transcript rows drawn.
4. Access request → match code (`daring-rare`, `task-bargain`, `shrug-cliff`) → wait state → approval → signed in, and the
   page polls every 2 s so the person never reloads.
5. The wake menu opens from the header at both widths, lists its two timer items, keeps the PR field's own typing, and
   Escape closes it while focus is on an item (the one keyboard path that already works).

## Limits (what this session could not prove)

- **Firefox only.** Findings 1, 4 and 6 are Firefox-observable; Chromium walked the same tab order correctly and the
  existing Chromium tests pass, so the gap is the Firefox keyboard path, not the DOM.
- **390×844 emulated, not a phone.** No IME, no software keyboard over the composer, no finger hit-testing, no
  pull-to-refresh. A real-phone pass is a separate session.
- **Keyboard cells are manual.** `shot` only clicks, so the tab walks are scripted Playwright keystrokes, not a person.
  VoiceOver and a physical keyboard on a phone are not covered (that is X30's session).
- **The scripted model, not a provider.** The failed-run finding uses `fail: "auth"`; a real provider failure may carry a
  different error and a different retry shape.
- **The starter/first-run gate is read from source, not from the dev page.** I did not boot `apps/web/src/dev.ts` in this
  session, so "starters work on the dev page" is inferred from `showStarters` rather than seen.
- **The 360 px dock pane was not tried.** No dock was opened at this width.
- **CLI wording is out of scope here**: `notre web requests` prints expiries as UTC ISO
  (`2026-11-30T07:47:26.311Z`) while the `notre serve` log prints the same moment as local 12-hour (`expires 08:47 AM`),
  and it prints `client Mozill…` truncated in the `Mozilla/5.0…` column. Worth a CLI session, not a web one.

## Open question I could not settle

Whether finding 2 (`!viewer.served`) is a deliberate product decision or an oversight: nothing in VISION row 14 or
`plans/23-dshfiles-review.md` says the served page should lose the starter rows, but the gate is written as if it were
intended (the onboarding card's own gate is explicit: "a served page never draws it"). The check that settles it: a
served-page test that asserts `[data-part="starters"] button` count `3` on a fresh home's empty thread — it fails today,
and its owner decides whether to fix the gate or the `✓` in VISION.

## Fixes landed during this session

None: this work order is report-only. Every row above is `open`, with its owning file and the assertion that would
reproduce it.

## Session log row (for the lead to copy into `references/last-sessions.md`)

| 2026-11-30 | web | macOS (Firefox 159, Playwright 1.65.1) | `apps/web/artifacts/e2-quality-firefox/report.md` | Firefox: Tab never leaves the composer (rail/header/sidebar unreachable, Chromium fine); a served page never draws the starter tasks or the first-run card (`!viewer.served`, VISION 14 is `✓`); a failed run keeps the row `running` and the composer on `Stop` until a reload; the Wake menu ignores Escape on its own button and drops focus to `<body>` when it closes; the copied `notre approve <code>` fails on a non-default home | report-only, nothing fixed |
