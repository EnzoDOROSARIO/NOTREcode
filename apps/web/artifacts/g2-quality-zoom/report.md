# QA report — web, served app at 200% browser zoom, macOS Chromium (G30)

Session: 2026-11-30, macOS (this Mac, arm64), the repo-pinned Playwright Chromium (`@playwright/test` 1.65.1).
Build under test: `main@origin` = `617702c2` (`test(web): capture the two same-named project groups at 1280 and 390`),
built once with `node apps/cli/build.ts --no-binaries` (`dist/.source-commit` = `617702c2e17f`), served by
`dist/notre.mjs serve --port 7398`.

Surface: **web, served** (`notre serve`, not the Vite dev entry). Host: macOS. Browser: Chromium driven by a Playwright
script, one context per cell, viewport-only screenshots (`fullPage: false`: the point is what the window shows).

Isolation proof: scratch home `/tmp/qa-g30/home`, `HOME=/tmp/qa-g30/user`, scratch project `/tmp/qa-g30/project`
(a real JJ repo: `main` bookmark on its base revision, one empty working copy on top), port `7398` (checked free with
`lsof -nP -iTCP:7398 -sTCP:LISTEN` first). No provider key and no signed-in CLI: every turn came from
`NOTRECODE_SCRIPTED_MODEL` (no token spent). `~/.notrecode` was not read or written; the live `notre serve` on 7340 was
never contacted. Only PIDs and one tmux session started here were stopped; the teardown is recorded at the end.

Scope of this pass: **browser zoom at 200%** and its neighbours (100% in the same window, a 390 px phone cell), on one
fixture, for five states: start/resume, a long composer and its mentions, a tool row's disclosure, one Review hunk,
and one harmless dialog's focus return. Not E30 (Firefox), not X30 (VoiceOver), not S29 (default-size walkthrough).

## The zoom setup: what was actually zoomed

**Headless Chromium has no page-zoom mechanism a script can press**, so the cells fix the _observables_ page zoom
produces and say so. Measured on a blank page in the same Chromium, with `getComputedStyle(documentElement).zoom` and
`window.visualViewport.scale` recorded beside `innerWidth`/`devicePixelRatio`:

| mechanism                                   | innerWidth × innerHeight | dpr   | visualViewport.scale | CSS `zoom` | a 100 px box measures                              |
| ------------------------------------------- | ------------------------ | ----- | -------------------- | ---------- | -------------------------------------------------- |
| start, 1280×800 window                      | 1280×800                 | 1     | 1                    | 1          | 100 px                                             |
| `Meta+=` / `Ctrl+=` (the zoom accelerator)  | 1280×800                 | 1     | 1                    | 1          | 100 px — **no effect**: the renderer never sees it |
| `Emulation.setPageScaleFactor 2` (pinch)    | 1280×800                 | 1     | 2                    | 1          | 100 px — scales the view, does not reflow          |
| `documentElement.style.zoom = 2` (CSS zoom) | 1280×800                 | 1     | 1                    | 2          | 200 px — the excluded substitute                   |
| **layout viewport of a 200% page zoom**     | **640×400**              | **2** | **1**                | **1**      | **100 px**                                         |

The last row is what each 200% cell sets (`viewport 640×400`, `deviceScaleFactor 2`), and every screenshot of it is
**1280×800 image pixels** — the same canvas as the 100% cell, at half the CSS pixels, which is exactly what Chromium
computes for page zoom 2 in a 1280×800 window (`innerWidth 640`, `innerHeight 400`, `devicePixelRatio 2`, media queries
at 640 px). Each image's row in the evidence table records the CSS viewport it was shot at, its image pixels and the
`dpr`, so the two are never confused.

What this cannot reproduce is in [Limits](#limits).

## Fixture recipe (reproduce exactly)

```sh
# 1. build once for this revision: the served bundle carries the web UI
node apps/cli/build.ts --no-binaries          # dist/notre.mjs, .source-commit 617702c2e17f

# 2. a sealed home, HOME and a real JJ project (Reviews needs a workspace on a bookmarked base)
mkdir -p /tmp/qa-g30/{home,user,project,logs}
cd /tmp/qa-g30/project && jj git init && printf '# qa g30 project\n' > README.md
#    app.ts (60 lines) and src/notes.md are written in the base revision, then:
jj describe -m base && jj bookmark create main -r @ && jj new

# 3. one scripted model for the whole session: text, a tool call, text — repeated, so any second message
#    draws a real tool row without an approval (tools_search is a read; shell_run parks on one)
node -e '...'   # /tmp/qa-g30/turns.json: [{text:[“Reply one: …”]}, {toolCalls:[{name:"tools_search",params:{query:"review a thread change set"}}]}, {text:[“Reply two after the tool row.”]}] × 6

# 4. the served app, in its own detached tmux session
tmux -L qa-g30 -f /dev/null new-session -d -s serve -x 140 -y 40 \
  "cd /tmp/qa-g30/project && env HOME=/tmp/qa-g30/user NOTRECODE_HOME=/tmp/qa-g30/home \
   NOTRECODE_SCRIPTED_MODEL=/tmp/qa-g30/turns.json NOTRECODE_OPEN=0 NO_COLOR=1 CI=1 \
   node <repo>/apps/cli/dist/notre.mjs serve --port 7398 > /tmp/qa-g30/logs/serve.log 2>&1"

# 5. one-use login links, one per browser context (three per pass, six for both themes)
HOME=/tmp/qa-g30/user NOTRECODE_HOME=/tmp/qa-g30/home node <repo>/apps/cli/dist/notre.mjs web login --json

# 6. the fixture's change set, through the app's own operations and the scratch home's owner token
#    (a served page carries `notrecode-served` only, no transport meta tags)
curl -sS -X POST http://127.0.0.1:7398/invoke/threads.create -H "authorization: Bearer $(cat $HOME/../home/secrets/SERVER_OWNER)" \
  -H 'content-type: application/json' -d '{"title":"G30 review fixture","project":"/tmp/qa-g30/project"}'
curl -sS -X POST http://127.0.0.1:7398/invoke/workspaces.create …   # → the workspace path
#    then rewrite `app.ts` there (5 of 60 lines edited) and `src/notes.md`

# 7. light first, then the same cells in dark: `web.theme` is installation state read at connect
HOME=/tmp/qa-g30/user NOTRECODE_HOME=/tmp/qa-g30/home node <repo>/apps/cli/dist/notre.mjs config set web.theme '{"mode":"dark","name":"default"}'
```

Cells: `zoom100-1280x800` (viewport 1280×800, dpr 1), `zoom200-640x400` (640×400, dpr 2), `phone-390x844`
(390×844, dpr 1, touch). One context per cell, one page per state (the app's earlier state cannot leak into the next
state), `reducedMotion: 'reduce'`, actions bounded at 25 s and each state at 180 s. Dark repeats the three states a
token decides — thread, mentions, Review hunk — in the same instance, so only `web.theme` differs. Every page collected
console `error`/`warning`, `pageerror` and responses ≥ 400: **42 pages, all four lists empty, zero problems**.

## Findings

Ranked worst first. Every number is read from the running page (or its computed style); the state's own screenshot is
named in the row, and the action path is in the evidence table.

| #   | Step                                                      | What happened (verbatim or measured)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | What a user expects                                                                                                                                                                                                       | Severity | Status                                                                                                                                                                                                                         |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Type anything in the composer, then read the Send button  | The button's only glyph is painted the same colour as its own fill, at **every** width and in both themes. Light theme, draft present: `button#send` `background-color: rgb(23, 23, 23)`, its icon span `background-color: rgb(23, 23, 23)`. Dark theme, draft present: `rgb(237, 237, 237)` / `rgb(237, 237, 237)`. Contrast 1:1 — the enabled Send is a blank filled square (`03`, `11`, `13`, `19`, `21`, `26`, `29`). The _disabled_ seat keeps a visible arrow (`fill rgb(239, 239, 241)`, `glyph rgb(95, 95, 102)`), so the glyph only disappears when the button becomes usable. As far as I could trace it: `styles.send` sets `color: 'bg'` (`apps/web/src/web/views/composer-component.ts:133`) but the shared `iconSquare` tone sets `color: 'fg'` (`packages/web-plugin/src/button-classes.ts:103`) and wins in the atomic sheet; the mask glyph fills `currentColor`, so it lands on the `fg` fill.                                                                                                          | The primary action's arrow is visible exactly when the action is available                                                                                                                                                | high     | open — `apps/web/src/web/views/composer-component.ts` (`styles.send`), with `packages/web-plugin/src/button-classes.ts` (`iconSquare`)                                                                                         |
| 2   | At 200% zoom: open a thread, fill a long draft (no Enter) | The bottom of the composer leaves the window. `seat 370→414 in 400` (both a 427-char draft and a 4189-char one; CSS viewport 400 px tall), and nothing can scroll to it: `documentElement.scrollWidth/clientWidth` and `scrollHeight/clientHeight` are equal (`0` overflow) while the shell's `<section>` is `overflow: hidden`. The field itself is capped at `max-height: 40dvh` (`composer-component.ts:115`) = 160 px here, but the bar under it is not counted, so the composer as a whole is taller than the pane it sits in. In `13` the Attach button is a sliver at the window's lower edge and the Send square is cut by it. At 100% the same draft keeps `seat 739→775 in 800`; on the phone `779→823 in 844`.                                                                                                                                                                                                                                                                                                 | The composer stays inside the window: whatever the draft's length, Attach and Send are fully on screen                                                                                                                    | high     | open — `apps/web/src/web/views/composer-component.ts` (the draft cap counts the field only), with the panel that hosts it (`apps/web/src/web/shell/thread/thread-panel-part.ts`)                                               |
| 3   | At 200% zoom: type ` @` in a draft                        | The mention list is pinned to the window's top edge and covers the app's first row: `#mentions` box `0→196` in a 400 px window (`12`), `0→196` again in dark (`29`), while at 100% it sits at `335→552` and on the phone at `51→431`. It also refuses to grow past the window: list `194/334` (200%, 6 of its rows) against `216/216` at 100%, and the row at the box's bottom edge is drawn half-cut (dark 200%: `last row bottom 335` inside a 196-tall box). A person reading at 200% therefore loses the tab strip and the thread title while the menu is open, and sees a clipped row instead of the next one.                                                                                                                                                                                                                                                                                                                                                                                                       | The list keeps its distance from the field, stays out of the app's top row, and does not cut a row at its own edge                                                                                                        | medium   | open — `apps/web/src/web/views/mention-composer.ts` (`#mentions` placement and max height)                                                                                                                                     |
| 4   | At 200% zoom: read a thread (and its expanded tool rows)  | Fixed chrome takes the window before the conversation does. The node that scrolls the timeline — the `div` inside the thread panel that wraps `#messages`, measured in each cell on an empty composer — is **`145→226` = 81 px of 400** at 200%, against **`81→698` = 617 of 800** at 100% and **`145→670` = 525 of 844** on the phone. Above it: the tab strip (`0→53`) and the thread header (`53→145`, the title row plus the model/preset row). Below it: the composer and its `3.7% Plan` row, `226→400`. Consequences on the same cell: `09` shows one reply line and no message above it; with a long draft the field takes its 160 px cap and the transcript is gone entirely (`13`: the last thing above the composer is the `3.7% Plan` row, and `#messages` measures `top -330`); opening the tool row (`14`) puts a `[data-part="tool-body"]` of `414` px — input `pre` 70, output `pre` 336 of `scrollHeight` 718 — behind that 81 px region, so the JSON needs two nested scrolls and shows about one line. | At any zoom the thread keeps a readable slice of the conversation, enough for a few lines of a reply or of an expanded tool body, and the header rows do not take more than the conversation does on a 400 px tall window | medium   | open — `apps/web/src/web/shell/thread/thread-panel-part.ts` (the header/composer partition), with `apps/web/src/web/views/timeline-component.ts` (`styles.toolBody`/`styles.toolPre`, `max-height: 320px`) for the second face |

If the list has to shrink, 3 is the cheapest real fix and can stand alone; 4 is the one that costs a low-vision reader
the most time, so it should not be dropped.

### Proposed red assertions per finding

This is a report-only pass, so no test was written; each row names the assertion that would fail today.

1. **Send glyph** — a system test (`apps/web/test/composer.system.test.ts` style): with a non-empty draft, for both
   `web.theme` modes, read `getComputedStyle(icon).backgroundColor` and `getComputedStyle(button).backgroundColor` and
   assert they differ (or a contrast ratio ≥ 3:1). Red today: both are `rgb(23, 23, 23)` / both `rgb(237, 237, 237)`.
2. **Composer inside the window** — a system test at `viewport 640×400, deviceScaleFactor 2`: open a thread, fill a
   4189-character draft, assert `seat.bottom <= window.innerHeight`. Red today: `414 > 400`.
3. **Mention list placement** — the same 640×400 cell: type ` @`, assert `#mentions` `top > 0` (it should stay below
   the app's top row) and that no `[role="option"]` is cut by the list's own box. Red today: `top 0`; the last row's
   bottom is `335` in a `196`-tall box.
4. **Transcript share at zoom** — the same cell: assert the element that scrolls the timeline (the parent of
   `#messages`, which needs a stable `id`/`data-part` before a test can name it) has
   `clientHeight >= 0.25 * window.innerHeight` with the tool row expanded. Red today: `81 < 100` at 640×400, while the
   same node passes at 1280×800 (617) and at 390×844 (525). _Propose, then re-measure_: my probe reached the node by
   geometry (`145→226`), so the first task is to give it a stable handle.

## Checked and NOT a problem

- **Page overflow.** `documentElement.scrollWidth === clientWidth` and `scrollHeight === clientHeight` in all 33
  cells: no horizontal or vertical page scroll anywhere, at 100%, at 200% and at 390.
- **The tab strip at 200%.** It overflows its own box (`scrollWidth 748` against `clientWidth 584` with four tabs open
  at 200%, `612` against `382` on the phone) but it is `overflow-x: auto`, so the last tab and its close button are
  reached by scrolling, and the same is true of the phone cell. A cut tab label at the right edge is the scroller
  working, not a lost tab.
- **Console and network.** 42 pages, all four evidence lists empty (`console error`/`warning`, `pageerror`,
  responses ≥ 400): zero.
- **Focus return.** Six trials (three cells × two themes): the composer had the focus (`textarea#message-draft`),
  ⌘K put it on `input#palette-input`, Escape brought it back to `textarea#message-draft`; the same for Settings
  (`button#settings-expand` inside the dialog, then back to `textarea#message-draft`). No trial touched Approve or any
  irreversible control, and no dialog leaked a change into the thread.
- **A long draft is capped, not unbounded.** `max-height: 40dvh` keeps the field itself at 320 px of 800, 160 of 400
  and 338 of 844, and the field scrolls its own text (`scrollHeight 1790` for 4189 characters). The _composer_ is what
  escapes its pane (finding 2), not the field.
- **One unbreakable token does not widen the page.** 3 × 47 characters with no space wraps inside the field at every
  width and leaves `scrollWidth === clientWidth` on the document and on the field.
- **A JSON-long tool output does not scroll sideways.** The output `pre` measures `700/700`, `588/588` and `338/338`
  (scrollWidth/clientWidth): it wraps or is truncated by the tool itself (`…` inside `description` values), so no
  horizontal scroll hides text.
- **The Review hunk reads correctly at 200%.** `15` shows `2 files +6 -6 base main`, the file rows with their status
  letters on the phone `358 px` and `608 px` rows in the pane (`diffRow 600/600`, `350/350`): no sideways scroll and no
  clipped line number. Dark (`30`) is readable: the removed line is dark red on the dark surface, not light-on-light.
- **The split toggle disappearing at 200% is the width rule, not a zoom bug.** `[data-review-layout="split"]` has
  height 0 at 640 CSS px and 28 px at 1280 — the same single-column rule the phone gets, driven by the CSS width.
- **Resume after a reload/tab.** In every cell, a fresh page on the same thread re-draws the full history (reply one,
  the tool row, reply two) with no console line: 6 cells, no reload loop, no lost turn.
- **The palette fits even a 400 px window.** At 200% (`16`) it holds the search field and six rows with the last one
  whole, and its own list scrolls.

## What worked (do not regress)

1. `notre serve` on a scratch home mints its own owner token, prints a one-use link, and the page connects
   (`#connection[data-status="connected"]`) in every context: 6 logins (three per pass, one per browser context), 42 connected pages, no manual step.
2. The scripted model answered every turn (no approval, no token) and a `tools_search` turn drew a real tool row with
   its status dot, name, arguments and expandable body.
3. Start, resume, a 4189-character draft, a mention list, a tool disclosure, a Review hunk through `⌘K → Open Review`,
   and two dialogs closed with Escape: all six states landed on all three widths, both themes, with no console noise.
4. The Review island's numbers agree with the fixture (`2 files`, `+6`, `-6`, `base main`) at 200% and at 390.
5. Every state stayed deterministic and bounded (each state finished; the watchdog never fired; zero failed states).

## Open question I could not settle

**Does the composer really escape, or does the _shell_ shrink the pane below the composer's minimum?** Both readings fit
the numbers: `seat 370→414` with an `overflow: hidden` shell and `0` document overflow. The check that settles it:
in the 640×400 cell, read the composer form's own `getBoundingClientRect().bottom` and its parent pane's
`clientHeight` side by side — if the form's bottom exceeds the pane's bottom, the form is unclamped; if they agree and
both exceed the window, the pane is. I measured the seat, the field and `#messages`, not the form, so I am not
claiming which of the two owns it.

## Limits

1. **This is not a real 200% browser zoom.** Headless Chromium has no zoom accelerator (measured above: the key does
   nothing) and no zoom UI to read, so each 200% cell sets the layout viewport and `devicePixelRatio` page zoom
   produces. Everything the layout can observe (`innerWidth`, `innerHeight`, `dpr`, media queries) matches; what is
   missing is the browser's own zoom chrome and indicator, `window.screen` (the emulation reports the emulated
   640×400 instead of the monitor), and any browser-level scrollbar thickening. A person at 200% on a Retina Mac also
   sees more physical detail than a 2× capture keeps.
2. **A real phone is not this phone.** 390×844 with `hasTouch`/`isMobile` reproduces the layout, not the device: IME
   and autocorrect, a finger's hit testing, the software keyboard covering the composer, pull-to-refresh and gestures
   are gaps, not passes. Conversely, a 200% desktop user has a mouse: the 44 px targets the app switches on below
   768 px are not needed here.
3. **Keyboard and screen reader are out of scope** beyond the six focus trials (X30 owns VoiceOver). I did not walk a
   full keyboard path at 200%.
4. **One fixture, one synthetic project.** The diff is 5 changed lines in one file plus one markdown edit; a 400-file
   change set, a rename tree or a binary file were not re-driven (they are covered by the Review island's own tests).
5. **The 81 px transcript region (finding 4) is a probe measurement, not the shot's own number**: a screenshot row
   records the `#messages` content height (463 at 200%), the probe records the `div` around it that clips and scrolls
   (`145→226`). Both come from the same instance on the same commit; the row in the table says which is which.
6. **Timing is not measured.** This is a legibility pass; no speed claim, no stopwatch, no memory number.

## Fixes landed in this session

None. This order is report-only: the deliverable is this report and its captures under `apps/web/artifacts/g2-quality-zoom/`
(browser zoom is not a source change), so all four findings stay `open` with the owner named per row.

## Cleanup record

Stopped only what this session started; `~/.notrecode` untouched, the live 7340 server never contacted.

```
tmux -L qa-g30 kill-session -t serve         # the served instance this pass drove
kill <the pid `notre serve` printed>           # plus any `server run` daemon on /tmp/qa-g30/home
rm -rf /tmp/qa-g30                           # scratch home, HOME, project and its thread workspaces
security delete-generic-password -s notrecode-<hash>   # the scratch home's own keychain service, if minted
```

## Session log row (for the lead, to add to `references/last-sessions.md`)

| Date       | Surface                                | Host                   | Report                                         | Top findings                                                                                                                                                                                                                                                                                                                                                                                                                                | Commit range |
| ---------- | -------------------------------------- | ---------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-11-30 | web at 200% browser zoom (pre-release) | macOS, Chromium 1.65.1 | `apps/web/artifacts/g2-quality-zoom/report.md` | 1) enabled Send's glyph is 1:1 against its own fill at every width and theme; 2) at 200% a long draft pushes Attach/Send below the window with nothing able to scroll to them; 3) at 200% the mention list pins to the window's top edge and cuts a row; 4) at 200% the timeline that scrolls the conversation is 81 px of 400, so a reply — or an expanded tool body — gets about one line, and a long draft takes the transcript entirely | `617702c2`   |

## Evidence

Thirty-three captures, named `<NN>-<cell>-<theme>-<state>.png`, all in this directory. `cell` is the window and zoom
the capture stands for; **`CSS viewport` is the layout viewport the page measured, `image px` is the file's own
pixels**, and the two differ exactly where browser zoom would make them differ.

| #   | file                                              | CSS viewport | image px | theme | state             | action path                                                                         | measured                                                                                                                                                      |
| --- | ------------------------------------------------- | ------------ | -------- | ----- | ----------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `01-zoom100-1280x800-light-thread.png`            | 1280×800     | 1280×800 | light | thread            | new thread → type the first message → Enter → type the tool turn → Enter            | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 739→775 in 800                                                                         |
| 2   | `02-zoom100-1280x800-light-resume.png`            | 1280×800     | 1280×800 | light | resume            | the same thread opened in a fresh tab from the thread list                          | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 739→775 in 800                                                                         |
| 3   | `03-zoom100-1280x800-light-composer-long.png`     | 1280×800     | 1280×800 | light | composer-long     | open the thread → fill a three-paragraph draft with one unbreakable token, no Enter | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 739→775 in 800<br>field 192 for 192 (427 chars)                                             |
| 4   | `04-zoom100-1280x800-light-composer-mentions.png` | 1280×800     | 1280×800 | light | composer-mentions | the same draft → type ` @`                                                          | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 739→775 in 800<br>field 215 for 215 (429 chars)<br>menu 335→552, list 216/216, 4 rows       |
| 5   | `05-zoom100-1280x800-light-composer-huge.png`     | 1280×800     | 1280×800 | light | composer-huge     | open the thread → fill a 20-paragraph, 4189-character draft, no Enter               | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 739→775 in 800<br>field 320 for 1790 (4189 chars)                                           |
| 6   | `06-zoom100-1280x800-light-tool-expanded.png`     | 1280×800     | 1280×800 | light | tool-expanded     | open the thread → click the tool row (Tools search)                                 | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 739→775 in 800<br>input pre 70/70                                                      |
| 7   | `07-zoom100-1280x800-light-review-hunk.png`       | 1280×800     | 1280×800 | light | review-hunk       | the fixture thread → ⌘K → “Open Review” → click app.ts                              | hunk pane 428 in panel 520                                                                                                                                    |
| 8   | `08-zoom100-1280x800-light-dialog-palette.png`    | 1280×800     | 1280×800 | light | dialog-palette    | open the thread → click the composer → ⌘K                                           | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 739→775 in 800                                                                         |
| 9   | `09-zoom200-640x400-light-thread.png`             | 640×400      | 1280×800 | light | thread            | new thread → type the first message → Enter → type the tool turn → Enter            | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 335→379 in 400                                                                         |
| 10  | `10-zoom200-640x400-light-resume.png`             | 640×400      | 1280×800 | light | resume            | the same thread opened in a fresh tab from the thread list                          | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 335→379 in 400                                                                         |
| 11  | `11-zoom200-640x400-light-composer-long.png`      | 640×400      | 1280×800 | light | composer-long     | open the thread → fill a three-paragraph draft with one unbreakable token, no Enter | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 370→414 in 400<br>field 160 for 223 (427 chars)                                             |
| 12  | `12-zoom200-640x400-light-composer-mentions.png`  | 640×400      | 1280×800 | light | composer-mentions | the same draft → type ` @`                                                          | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 370→414 in 400<br>field 160 for 223 (429 chars)<br>menu 0→196, list 194/334, 6 rows         |
| 13  | `13-zoom200-640x400-light-composer-huge.png`      | 640×400      | 1280×800 | light | composer-huge     | open the thread → fill a 20-paragraph, 4189-character draft, no Enter               | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 370→414 in 400<br>field 160 for 1798 (4189 chars)                                           |
| 14  | `14-zoom200-640x400-light-tool-expanded.png`      | 640×400      | 1280×800 | light | tool-expanded     | open the thread → click the tool row (Tools search)                                 | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 335→379 in 400<br>input pre 70/70                                                      |
| 15  | `15-zoom200-640x400-light-review-hunk.png`        | 640×400      | 1280×800 | light | review-hunk       | the fixture thread → ⌘K → “Open Review” → click app.ts                              | hunk pane 699 in panel 919                                                                                                                                    |
| 16  | `16-zoom200-640x400-light-dialog-palette.png`     | 640×400      | 1280×800 | light | dialog-palette    | open the thread → click the composer → ⌘K                                           | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 335→379 in 400                                                                         |
| 17  | `17-phone-390x844-light-thread.png`               | 390×844      | 390×844  | light | thread            | new thread → type the first message → Enter → type the tool turn → Enter            | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 779→823 in 844                                                                         |
| 18  | `18-phone-390x844-light-resume.png`               | 390×844      | 390×844  | light | resume            | the same thread opened in a fresh tab from the thread list                          | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 779→823 in 844                                                                         |
| 19  | `19-phone-390x844-light-composer-long.png`        | 390×844      | 390×844  | light | composer-long     | open the thread → fill a three-paragraph draft with one unbreakable token, no Enter | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 779→823 in 844<br>field 332 for 332 (427 chars)                                             |
| 20  | `20-phone-390x844-light-composer-mentions.png`    | 390×844      | 390×844  | light | composer-mentions | the same draft → type ` @`                                                          | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 779→823 in 844<br>field 332 for 332 (429 chars)<br>menu 51→431, list 378/378, 7 rows        |
| 21  | `21-phone-390x844-light-composer-huge.png`        | 390×844      | 390×844  | light | composer-huge     | open the thread → fill a 20-paragraph, 4189-character draft, no Enter               | send enabled: fill rgb(23, 23, 23), glyph rgb(23, 23, 23)<br>seat 779→823 in 844<br>field 338 for 2876 (4189 chars)                                           |
| 22  | `22-phone-390x844-light-tool-expanded.png`        | 390×844      | 390×844  | light | tool-expanded     | open the thread → click the tool row (Tools search)                                 | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 779→823 in 844<br>input pre 70/70                                                      |
| 23  | `23-phone-390x844-light-review-hunk.png`          | 390×844      | 390×844  | light | review-hunk       | the fixture thread → ⌘K → “Open Review” → click app.ts                              | hunk pane 699 in panel 919                                                                                                                                    |
| 24  | `24-phone-390x844-light-dialog-palette.png`       | 390×844      | 390×844  | light | dialog-palette    | open the thread → click the composer → ⌘K                                           | send disabled: fill rgb(239, 239, 241), glyph rgb(95, 95, 102)<br>seat 779→823 in 844                                                                         |
| 25  | `25-zoom100-1280x800-dark-thread.png`             | 1280×800     | 1280×800 | dark  | thread            | new thread → type the first message → Enter → type the tool turn → Enter            | send disabled: fill rgb(35, 35, 37), glyph rgb(149, 149, 156)<br>seat 739→775 in 800                                                                          |
| 26  | `26-zoom100-1280x800-dark-composer-mentions.png`  | 1280×800     | 1280×800 | dark  | composer-mentions | the same draft → type ` @`                                                          | send enabled: fill rgb(237, 237, 237), glyph rgb(237, 237, 237)<br>seat 739→775 in 800<br>field 215 for 215 (429 chars)<br>menu 142→552, list 409/409, 8 rows |
| 27  | `27-zoom100-1280x800-dark-review-hunk.png`        | 1280×800     | 1280×800 | dark  | review-hunk       | the fixture thread → ⌘K → “Open Review” → click app.ts                              | hunk pane 428 in panel 520                                                                                                                                    |
| 28  | `28-zoom200-640x400-dark-thread.png`              | 640×400      | 1280×800 | dark  | thread            | new thread → type the first message → Enter → type the tool turn → Enter            | send disabled: fill rgb(35, 35, 37), glyph rgb(149, 149, 156)<br>seat 335→379 in 400                                                                          |
| 29  | `29-zoom200-640x400-dark-composer-mentions.png`   | 640×400      | 1280×800 | dark  | composer-mentions | the same draft → type ` @`                                                          | send enabled: fill rgb(237, 237, 237), glyph rgb(237, 237, 237)<br>seat 370→414 in 400<br>field 160 for 223 (429 chars)<br>menu 0→196, list 194/510, 10 rows  |
| 30  | `30-zoom200-640x400-dark-review-hunk.png`         | 640×400      | 1280×800 | dark  | review-hunk       | the fixture thread → ⌘K → “Open Review” → click app.ts                              | hunk pane 699 in panel 919                                                                                                                                    |
| 31  | `31-phone-390x844-dark-thread.png`                | 390×844      | 390×844  | dark  | thread            | new thread → type the first message → Enter → type the tool turn → Enter            | send disabled: fill rgb(35, 35, 37), glyph rgb(149, 149, 156)<br>seat 779→823 in 844                                                                          |
| 32  | `32-phone-390x844-dark-composer-mentions.png`     | 390×844      | 390×844  | dark  | composer-mentions | the same draft → type ` @`                                                          | send enabled: fill rgb(237, 237, 237), glyph rgb(237, 237, 237)<br>seat 779→823 in 844<br>field 332 for 332 (429 chars)<br>menu 0→433, list 431/510, 10 rows  |
| 33  | `33-phone-390x844-dark-review-hunk.png`           | 390×844      | 390×844  | dark  | review-hunk       | the fixture thread → ⌘K → “Open Review” → click app.ts                              | hunk pane 699 in panel 919                                                                                                                                    |

A fifth probe measured the expanded tool row in the same instance (thread with a `Tools search` row, at each of the
three cells): `[data-part="tool-body"]` is `414 px` tall at every width (input `pre` 70, output `pre` 336 with
`scrollHeight` 646 / 718 / 862), and the viewport that clips it measures **617 px of 800** at 100%, **81 px of 400** at
200% and **525 px of 844** on the phone. Screenshots `06` (1280), `14` (200%) and `22` (390) are the same state.
