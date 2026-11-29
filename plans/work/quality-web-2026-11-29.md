# Quality session: web, Linux, 2026-11-29

One person using the served page the way the quick start describes, on this Linux host, at 1280×900 and 390×844.
Ranked worst first. Fixed findings carry the commit that closed them; the rest are handed on with the cheapest failing
test named.

- **Surface:** web (`mao serve`, the built page, no dev server).
- **Host:** Linux 6.18 (CachyOS), Node 24.21.0, Chromium 159 through Playwright 1.65.1, headless.
- **Revision under test:** `95ca4808` (bundle built once, `node apps/cli/build.ts --no-binaries`, source commit in
  `apps/cli/dist/.source-commit`).
- **Isolation:** scratch home `/home/astahmer/qa-web-session/home`, scratch project `…/project`, `mao serve --port 7398`,
  `MAOCODE_SCRIPTED_MODEL=turns.json`. The live `~/.maocode` and the 7340 server were never touched.
- **Driving:** the typed commands first — click `Pair WebMCP` in the tab (the human-confirmed pairing), then
  `mao page tools` / `mao page call --pairing <id>` for everything the page exposes as a tool. Playwright for the rest:
  the composer's send, approvals, the palette's own rows, and measurement of what the commands cannot see (geometry,
  scroll width, target sizes). Evidence in `.tmp/quality-web-2026-11-29/` (git-ignored): the screenshots, and
  `page-tools.json`, the 50 tools one paired tab registered.

## Findings

| # | Step | Verbatim | What a user expects | Severity | Status |
| - | ---- | -------- | ------------------- | -------- | ------ |
| 1 | Settings (⌘K → Open settings) at 1280 and 390 | `Open as tab {"left":957.02,"top":43.39,"right":996.61,"bottom":82.98}` under `Close settings {"left":983.03,"top":30.19,"right":1009.81,"bottom":56.97}`; at 390 `Open as tab {330,16,374,60}` under `Close {332.81,13.19,376.81,57.19}`; `elementFromPoint(352, 34)` → `Close settings` | Two controls in a header are two targets: the one under the finger is the one that runs | **blocker** (390: the control is unreachable; a tap closes the dialog) | fixed, `fix(web): stop the Settings close button covering Open as tab` |
| 2 | Press `?` on a freshly loaded page | nothing; the sheet's own first group says `?\tShow this sheet` | The page answers the keys it prints | **major** | fixed, `fix(web): bind ? in the shell, where the lazy sheet can be opened` |
| 3 | Row `⋯` (thread actions), `Share as draft`, `Plan`, `Select threads`, the bell, `Context window`, `Hide the left sidebar` | row menu `["Rename","Fork","Archive","Open to the side"]`; the page's own controls `Share as draft`, `Plan`, `Select threads`, `Notifications`, `Context window`, `Hide the left sidebar` | Every user-visible action is a typed command (`page.*`), so WebMCP, a replay and a test reach it too (golden rule 12) | **major** | open, 8 actions |
| 4 | Settings → the left nav, both widths | `General · General · Sessions · Agents & models · Profile · … · Plugins · Plugins · Leftovers · … · Data · Usage · Traces · Backup · Advanced · …` | A group heading and a section row are different things | medium | open |
| 5 | `mao page tools --remote-url http://127.0.0.1:7398` | `{"ok":false,"error":{"code":"missing_required","message":"Missing required flag: --pairing",…}}` while `mao help page tools` lists `--pairing` as an ordinary flag | The help says which flags it requires | low | open |
| 6 | Click `Pair WebMCP` | `WebMCP paired for local · http://127.0.0.1:7398 · expires after 5 minutes · <id>` occupying the top row of every screen for five minutes, with `Revoke WebMCP` as the only way out | A status strip a person can dismiss without revoking the pairing | low | open |
| 7 | Settings → General | `455 of 455 settings`; 233 number inputs in the DOM at once | The settings list paints the section it shows, not every section | low (measure before claiming) | open |
| 8 | `mao page call page.composer.send` from the paired tab's agent | `{"ok":false,"error":{"message":"This action is not available to automation. Use its in-page control, or list the paired tools again."…}}` | correct; the hint names the in-page control first | — | works, keep |

### Finding 1, the shape of the bug

`Recipes.Dialog.style()` paints the dialog's close button in the panel's corner (`position: absolute;
inset-inline-end: space.sm`), over the panel's content box. The header's `Expand` / `Open as tab` row was right-aligned
to that same content edge, so at 1280 the close covered the last 14 px of `Open as tab` and at 390 it covered 41 of its
44 px — a tap on the tab icon closed the dialog. The regression test measures boxes on the running page rather than
naming a class: `apps/web/test/settings-header.system.test.ts`, red at both widths before the fix
(`Open as tab … does not sit under Close … : expected true to be false`).

### Finding 2, why the key could never work

`views/shortcuts.ts` bound `?` → `Message.Toggled()` inside the sheet's own `Bundle.lazy`, and the sheet draws nothing
until it is opened: the only handler that could open it lived in a chunk that only loads after it is open. The drift test
in `apps/web/test/shortcuts.effect.test.ts` counted `'?'` as bound *by the sheet*, which is what let the lie stand. The
fix moves the binding to the shell's key entry in `main.ts` (always live, `whileTyping` denied, so the composer still
types `?`), removes the bundle's own `?` so one press cannot toggle twice, and records the key in `WebCommands.keys` as a
binding to `page.shortcuts.open`.

### Finding 3, every action without a typed command

The page's catalogue is `WebCommands.of(pageActions)`; the paired tab exposed 50 tools, of which 17 are `page.*` and rest
are layout and kernel operations. These user-visible actions are in neither:

- the thread row's menu: `Rename`, `Fork`, `Archive`, `Open to the side` (`threads.rename` / `threads.fork` /
  `threads.archive` exist as operations, but no `page.*` command reaches them);
- `Share as draft` (one per assistant message);
- `Plan` in the composer (plan mode, read-only);
- `Select threads` (bulk selection mode);
- `Notifications` (the rail's bell, and the inbox rows it opens);
- `Context window` (`6.4k of 200k tokens`, a read the snapshot does not carry either);
- `Hide the left sidebar` (`title="Ctrl+Alt+B"`).

Cheapest first fix: `page.thread.rename` / `page.thread.archive` / `page.thread.unarchive` as three actions in
`shell-actions.ts` with specs in `ui-control/commands.ts`, a row each in the row menu's palette context, and
`webmcpLocal: false` (a person's decision on a shared thread). A failing-first test:
`apps/web/test/ui-control-commands.test.ts` already fails when an action has no spec — add the inverse, a test that names
the controls in this list and asserts a command exists for each.

## What worked, do not regress

1. **First message, no setup:** typed into the composer, `Send` answered from the scripted model, the thread appeared in
   the sidebar under `No project`, the tab title took the message. Empty console, page-error, request-failed and 4xx
   streams at every state this session reached.
2. **The typed commands really do drive the page:** `page.composer.type` wrote into the box, `page.state` read the thread
   and the overlays, `page.settings.open` / `page.settings.section` / `page.settings.tab` moved the dialog, and a human
   command (`page.composer.send`) was refused for an agent with a recovery hint.
3. **Archive + Undo:** `Archived “Scratch project question”  Undo`, and Undo put the row back.
4. **Inline rename** from the row menu, and the tab title followed it (QA #14's old-title bug stayed fixed).
5. **Palette:** ⌘K opens 30 rows (`New thread`, `Change agent or model`, `Open settings`, `Wake me when…`,
   `Keyboard shortcuts`, one `Open <panel>` per registered view), Escape closes it. `/` in an empty composer opens the
   same palette (`SlashAsked` → `PaletteAsked`) — by design, not a second list.
6. **Settings persist without a Save:** changed `plugins.probation.maxDefects` 3 → 2 in the dialog,
   `config.json` held `"maxDefects": 2` afterwards.
7. **390 wide:** `scrollWidth == clientWidth` on the landing, the thread and Settings; every visible control 44 px tall
   (no `SMALL_TARGETS`); the drawer, the Menu and the settings sheet all fit.
8. **The pairing flow is honest:** the id the tab prints is what `mao page tools` takes, the tab lists exactly the
   commands an agent may run, and the page tools carry their input Schema.

## Limits

1. The model was the scripted provider. The offline fallback (no model account at all) was not re-driven on the web this
   session: it is the same code path the previous session proved, and the scripted provider is what keeps a run free.
2. No real touch hardware: taps are Chromium's, at 390×844 with `hasTouch`.
3. Headers other than Settings and the thread list were not swept for the overlap class of finding 1.
4. Finding 7 counts DOM nodes and settings; it is not a timing measurement.
5. The CLI, TUI and remote surfaces are out of scope for this session.

## Evidence

- Screenshots and `page-tools.json`: `.tmp/quality-web-2026-11-29/` (git-ignored, as for earlier sessions).
- Regression tests added: `apps/web/test/settings-header.system.test.ts` (new), and the drift/binding cases in
  `apps/web/test/shortcuts.effect.test.ts` and `apps/web/test/ui-control-commands.test.ts`.
- The two fixes were re-measured on the running dev page after the change: `?` opened the sheet at both widths
  (`50-verify-question-*.png`), and the header read
  `expand 234–278, tab 282–326, close 333–377` at 390 and `865–905 / 909–949 / 983–1010` at 1280
  (`51-verify-settings-header-*.png`), with no page errors.
