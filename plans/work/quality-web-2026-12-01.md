# Quality session: web, macOS, 2026-12-01

One person using the served page the way the quick start describes: `mao serve --port 0`, the built page, at
1280×800 and 390×844, light and dark. Ranked worst first. Two findings are fixed with a failing-first test; the rest
carry the step, the verbatim line and the cheapest fix.

- **Surface:** web (`mao serve`, the built page, no dev server).
- **Host:** macOS, Node 24.21.0, Chromium through Playwright 1.65.1, headless.
- **Revision under test:** bundle built from `96cb667fe1b5` (`node apps/cli/build.ts --no-binaries`), rebuilt at
  `f850825080eb` to prove the two fixes on the running page.
- **Isolation:** scratch home `~/fleet/tmp/qa-web-9PKbZ4/home`, scratch project `…/qa-web-9PKbZ4/project`,
  `mao serve --port 0` (55421, then 57237 after the rebuild), `MAOCODE_SCRIPTED_MODEL=turns.json`. The live
  `~/.maocode` and the 7340 server were never touched.
- **Driving:** Playwright, one context per state, four evidence streams collected per page (console `error`/`warning`,
  `pageerror`, `requestfailed`, responses ≥ 400): every leg reported **empty** arrays. Evidence in
  `.tmp/quality-web-2026-12-01/shots/` (git-ignored) with `metadata.md` beside it: viewport, scheme, action path, wait.

## Findings

| # | Step | Verbatim (trimmed) | What a user expects | Severity | Status |
| - | ---- | ------------------ | ------------------- | -------- | ------ |
| 1 | `#open-settings`, stay on General | `482 of 482 settings`; the dialog's text is **113 244 characters**; 233 number inputs in the DOM | Settings paints the section it shows, not all 482 controls and their descriptions | medium | open — `apps/web/src/web/views/settings-sections-component.ts` (previous report's finding 7, unchanged) |
| 2 | Settings → the left nav | `General · Session · Sessions · Agents & models · Profile · … · Past sessions`; `Session` = “This browser signs out after 8 hours idle, or at 2026-12-08 01:09 UTC… Extend by 1 day”, `Sessions` = “This device holds a browser session… Sign out this device” | Two pages a person can tell apart by name: one extends this browser's session, the other ends a device's | medium | open — naming decision, no code defect; the pair differs by one letter |
| 3 | `mao web login --json` on a running server, then `mao serve --port 0 --json` | login: **6 lines**, pretty-printed `{\n  "link": …, \n  "qr": …`; serve: **one line** `{"url":"http://127.0.0.1:55421","wsUrl":"ws://…"}`. `mao status --json` is 126 lines | One record per line from `--json`, the rule `serve.ts` states for itself (“a server prints once and a reader following the output takes a record per line”) | medium | open — generated commands render through `apps/cli/src/exposed/call.ts` (`formats.prettyJson`), hand-written ones do not; a wide change, needs a decision |
| 4 | Press `?` | row `⌘+Enter  Interrupt the running turn and send now` → `page.run.interruptpage.composer.send`; measured gap between the two `<code>`: **0 px**; selecting the row gives that one impossible id | Each id is its own id, and a copy of the row is two ids | low | **fixed — `2dc3a468f`** |
| 5 | Press `?`, read “Composer” | `Enter`, `⇧+Enter`, `⌘+Enter` — no row for `/` | The sheet lists the keys the shell answers; `/` in an empty composer opens the command list (`views/composer-component.ts:378`) | low | **fixed — `8004c81e9`** |
| 6 | Thread list header, 1280 and 390 | `Select threads` is a `button` of `264×36` (447×36 wide), `background rgba(0,0,0,0)`, `border 1px solid rgba(0,0,0,0)`, no icon, next to `＋ New thread` | A row that reads as a control before the pointer lands on it; the hover tint alone is the only affordance | low | open — `views/thread-list-component.ts` (`#thread-select`) |
| 7 | 390, `#open-settings` | the element carrying `role="dialog" aria-modal="true" aria-labelledby="settings-title"` has box `{l:16,t:397,w:358,h:50}`, `overflow:auto`, `scrollHeight 48`, while its content is 1 270 px tall and scrolls in an inner div (wheel → `scrollTop 510`, `Improve` reachable and clickable) | The modal's own box is the sheet a person sees; a screen reader's and a scroller's idea of the sheet agree with the paint | low | open — as far as I could trace it, the sheet's height comes from a flex child with `overflow` rather than the dialog; no fix attempted |
| 8 | Settings → nav, 1280 and 390 | group headings (`Agents & models`, `Data`, `Advanced`) and section rows share one column and one weight family; only `color: fg-subtle` + `fontSize: xs` separate them | A heading is visibly not a row | low | open — design; the previous report filed the same shape |

Ranking note for a long list: 1–3 are the ones worth a work order now. 6–8 are polish and can wait behind them.

## Checked and NOT a problem

- **First message with no model account answers.** Fresh home, `#message-draft` → `#send`: `Scratch reply 1: the
  scripted model answered without spending a token.` (`02-first-message-desktop.png`).
- **No horizontal overflow at 390**, on five states (thread, drawer open, drawer Escaped, Settings sheet, dark
  thread): `scrollWidth 390 = clientWidth 390` every time.
- **Every phone target is ≥ 44 px**: `#open-sidebar` 44×44, `#message-draft` 340×44, `#send` 44×44, `#attach` 44×44,
  `#context-meter-bar` 65×44, `#plan-toggle` 69×44. Zero controls under 44 in the mobile pass.
- **The Settings header is still fixed** (the 2026-11-29 blocker): `Open as tab` spans 928→964, `Close settings`
  968→999; `elementFromPoint` on the middle of `Open as tab` returns its own `span`, not the close button.
- **The `?` sheet's last row is not clipped**: its list is `scrollHeight 702 > clientHeight 473` with
  `overflow-y: auto`; the screenshot catches it mid-scroll (`95-shortcut-sheet-geometry.png` not kept, measured
  live).
- **Long titles ellipsise**: tab labels carry `overflow:hidden; text-overflow:ellipsis; white-space:nowrap`
  (`a supercalifragilistic…` in `121-slash-opens-palette.png`).
- **No setting description is truncated by its own box**: 0 elements in the Settings dialog with
  `scrollHeight > clientHeight` (the mid-sentence cut in `09-settings-general-desktop.png` is the scroll viewport).
- **Archive + Undo works**: `Archived “…” Undo` toast, the row returns on Undo.
- **Rename works inline**: `#rename-<threadId>` opens with the title, Enter saves.
- **Empty states name the next step**: palette `No commands or threads match.`; thread search `No threads found.` +
  `Clear search`; Traces `Tracing is off… Turn tracing on`; Health `No background failure reported… Run doctor`.
- **A path nobody built is a 404** on a project with no `.maocode` (recheck 9).
- **Dark is a real token set**: `body` `rgb(20, 20, 21)`, text `rgb(237, 237, 237)`; nothing light-on-light seen.
- **A model with no account cannot be picked**: `anthropic/claude-opus-4-5` is disabled in the model sheet, so a turn
  cannot be started into a missing account by accident.
- **Closing the Threads panel is recoverable**: `Group actions → New Threads` reopens it (`?panel=p5&view=threads`),
  and the palette's `Open Threads` does the same; the drawer's own list at 390 never loses it.

## What worked (do not regress)

- Sign-in from the `#login=` link, one use, straight into `?panel=p1&view=thread`.
- The palette: 44 action rows, `↩`-searchable, `No commands or threads match.` when nothing does; opening Settings
  from it (`Open settings`, `Open settings as a tab`).
- All 24 Settings sections open, and each paints its own content (Session, Sessions, Usage, Traces, Health, Backup,
  Past sessions, Plugins — `59 of 89 enabled`).
- Panels: `New thread` tab, `Split right`, `All tabs (1)`, `Move to main area`, `Group actions` with its 43
  `New <view>` rows and `Reset layout`.
- Notifications: the bell lists `Run finished: agent.turn · Finished 13m · Completed in “…”`.
- Four console/pageerror/network streams empty on every leg — no page error once in the whole session.

## Open question I could not settle

Is the pretty/one-line split in `--json` deliberate — a generated command printing a document, a hand-written one a
record — or drift? The check that would settle it: `mao web login --json | wc -l` and `mao serve --port 0 --json | wc -l`
in the same CI job, asserted equal, or a sentence in `apps/cli/README.md#json-contract-and-exit-codes` saying which.

## Limits

- One host (macOS), one browser (headless Chromium), no real phone: **IME, the software keyboard over the composer,
  pull-to-refresh and finger hit-testing are unverified**, not passed.
- The dark cells were shot after `config set web.theme`; the first-run setup card is gone by then, so the dark pair is
  not the pristine fixture (the light first-run cell is).
- Not driven this session: WebMCP pairing (needs a person at the browser), approvals, the remote pair, the workflow
  panels behind plugins that ship off.
- Finding 7 names a cause traced only to the box measurement; anything deeper is a guess and is not stated as one.
- The session ran longer than the 45 minutes asked for (~75): each leg re-opened a context, and the dock layout is
  per device id, so panels accumulated and had to be re-found.

## Fixes

| Finding | Change | Commit | What changed | Failing-first test |
| ------- | ------ | ------ | ------------ | ------------------ |
| 4 | `2dc3a468f` | `fix(web): separate the commands a shortcut row names` | A command row writes `, ` between its ids and carries `<group>/<binding>` in `data-command-row` | `apps/web/test/shortcuts-commands.test.ts` — “a row naming two commands writes both ids apart” |
| 5 | `8004c81e9` | `fix(web): list `/` in the shortcut sheet` | The Composer group gains `{ keys: ['/'], action: 'Open the command list from an empty composer', commands: ['page.palette.open'] }` | `apps/web/test/shortcuts.effect.test.ts` — the drift case now holds `views/composer-component.ts` to `listsBinding('/')` |

Gates run on each commit: `node --run typecheck` (affected: `@maocode/web`), `node --run lint` (0 errors, 557
warnings within caps), `node --run fmt:check`, the two shortcut suites (11 tests), and once at the end
`node verification/src/scratch/main.ts map --check` → `✓ feature map: 116 features cover all 761 registered
operations`. No operation was added, so `node --run features:check` did not apply.

Proof on the running page, new bundle: `120-shortcuts-fixed.png` (row `Composer/Mod+Enter` reads
`page.run.interrupt, page.composer.send`, new row `Composer//` reads `/ Open the command list from an empty
composer`) and `121-slash-opens-palette.png` (`/` still opens the palette).

## Work orders for what is left

1. **Settings › General paints every setting (finding 1).** Own: `apps/web/src/web/views/settings-sections-component.ts`.
   Failing-first: a scene test asserting the General section's rendered control count is bounded (e.g. the first
   section's settings only, or a virtualisation window), red today at 482 controls / 113 244 characters.
   Landing: `node --run typecheck`, `pnpm exec vitest run apps/web/test/settings-sections.effect.test.ts`, and a
   `MAOCODE_SCREENSHOTS=1` refresh of the Settings artifact.
2. **`Session` vs `Sessions` (finding 2).** Own: `apps/web/src/web/effect-ui/islands.ts` (labels) or one merged
   island. Failing-first: a check that no two Settings tabs' labels differ only by a trailing `s`, naming both ids
   and the one-line fix. Landing: the rename plus `apps/web/test/sessions.system.test.ts:130`
   (`settingsTab(page, 'Sessions')`) and the `Settings › Sessions` doc comments in the five files that carry them.
3. **`--json` shape (finding 3).** Own: `apps/cli/src/exposed/call.ts` (`formats.prettyJson` at the two call sites).
   Failing-first: a CLI test asserting `mao web login --json` prints one line while a failure prints one envelope.
   Landing: `pnpm exec vitest run apps/cli/test/render-parity.test.ts` may need a baseline pass
   (`MAOCODE_RENDER_BASELINE=1`) if any case prints generated JSON.
4. **`Select threads` (finding 6).** Own: `apps/web/src/web/views/thread-list-component.ts`. Failing-first: a scene
   test asserting the row renders its icon like `#new-thread` does. Landing: `apps/web/test/thread-list.effect.test.ts`.
5. **Phone Settings dialog box (finding 7).** Own: `apps/web/src/web/views/settings-sections-component.ts` /
   `shell/chrome-parts.ts`. Failing-first: a `system` test at 390 measuring the `aria-modal="true"` element's box
   against its content height (today 50 vs 1 270). Landing: `settings-header.system.test.ts` grows the case.
6. **Settings group headings (finding 8).** Own: `apps/web/src/web/views/settings-sections-component.ts` styles.
   Failing-first: none worth writing (a visual weight change); ship with the screenshot pair refreshed.
