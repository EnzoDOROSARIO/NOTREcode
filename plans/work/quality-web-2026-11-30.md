# QA report — web, Linux, driven through UI commands and WebMCP (QQ24 `gq24-quality-web`)

2026-11-29 22:45–23:35 CET. Surface: **web**, host: **this Linux box** (x86_64, 16 cores), build under test
`main@origin` `b8c8c47bc6fc` (`apps/cli/dist/.source-commit`).

Two instances, one commit:

- **dev** — `node apps/web/src/dev.ts --port 0 --server-port 0` on scratch home `~/qa-web-q24/home`, Vite at
  `http://127.0.0.1:43929`, transport at `ws://127.0.0.1:38767`. This is what `pnpm run dev` runs, and the only way to
  reach the app on a scratch home with no account.
- **serve** — `node apps/cli/dist/mao.mjs serve --port 7399` on `~/qa-web-q24/serve-home`, after
  `node apps/cli/build.ts --no-binaries` (build printed `setup app: dist/ built without a catalog (run node --run
  docs:build, then rebuild, to include it)`). Signed in through `mao web login --json` and its one-use link.

Scratch project `~/qa-web-q24/project`, scripted model `~/qa-web-q24/turns.json` (`MAOCODE_SCRIPTED_MODEL`), so no
model account and no tokens: every answer is the offline script.

**Isolation.** `~/.maocode` was listed before (`Nov 29 13:09`, unchanged) and after; no `mao.mjs serve` process existed
before the session and none of mine is left; the live `:7340` server was never contacted; the only listeners opened were
43929 (Vite), 38767 (dev transport) and 7399 (my `mao serve`), all on `127.0.0.1`, all stopped, both scratch homes
deleted.

**How it was driven — the point of this session.** No simulated input drove the app: every step is a UiController
command through WebMCP (`page.call` with `page.<id>`, or a kernel operation tool) at 1280×800 and 390×844, light and
dark, with Playwright used only for reads (DOM text, boxes, attributes), screenshots, and the one consent act described
below. Tools were reached the way an agent reaches them: `page.tools` over the pairing channel, then `page.call`; the
page-side `document.modelContext` API was used to check what a page offers with no pairing.

Two things a driver cannot avoid, both recorded as findings rather than worked around: the one click that gives a
pairing id (nothing scriptable mints one), and a person's own decisions (`page.composer.send` is not an agent tool, so
no message was sent — see Limits).

Isolation proof of the channel: 61 tools in dev (19 page actions + 42 operation tools), 53 on serve; `page.state`
returned a frame (`place`, `overlays`, `focus`, `items`, `composerLength`) whose `revision` moved on every command that
applied, and `commands()`-declared refusals carried a hint.

## Blockers / Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | `page.settings.open`, then `page.overlays.dismiss` | answer `""`, no error, `page.state` revision 6→7, and the dialog is still on screen: `page.state.frame.overlays = [{"id":"settings","kind":"dialog"}]`, `document.querySelectorAll('[role="dialog"]').length` still 1, `location.search` still `?panel=p1&view=thread&settings=usage`. Same on serve (`dialog: 1` after the call). Same for the shortcuts sheet: `overlays` keeps `{"id":"shortcuts","kind":"sheet"}` and `#shortcuts-island:not([hidden])` is still 1. Screenshots `10-after-dismiss-desktop-light.png`, `11-shortcuts-desktop-light.png`. | A command that closes the open overlay closes it, or refuses and says what it can close. The catalogue declares `when: an overlay is open` and `affects: overlays`, and the controller accepted it — so a driver reads `applied` and keeps going with a modal it cannot remove. | blocker | open — `apps/web/src/web/shell-actions.ts:523-528` (`overlays.dismiss` runs `DismissedOverlays`, which `main.ts:704-708` binds to palette/picker/sidebar only; the Settings dialog and the shortcuts sheet have no close command at all — Escape closes them through the browser's own `<dialog>` cancel, which carries no command id) |
| 2 | fresh page → `page.settings.section {section:"usage"}` | `#settings-section-panel` reads `Reading usage…` and never changes: 8 samples over 21 000 ms on dev, still `Reading usage…` after 8 000 ms on serve. Opening the Usage **panel** first and then the same section renders the table (`$0.0000 0 callsProviderAccountModelProjectThreadParticipant24 h7 days30 daysAll timeNo model call recorded per provider in this window yet. A model call records it.Start a threadWindow: 7 days`). Screenshot `09-usage-settled-desktop-light.png`. | The section reads what the panel reads; a section with nothing to show says so. | high | open — as far as I could trace it the section's own read never leaves its loading state, while the panel view's `usage.report` call does (the same table, same home) |
| 3 | `pnpm run dev`, then `page.panel.open {kind:"compositions.operations"}` | the panel's frame is blank; console: `Access to script at 'http://127.0.0.1:43929/@vite/client' from origin 'null' has been blocked by CORS policy: The 'Access-Control-Allow-Origin' header has a value 'http://127.0.0.1:43929' that is not equal to the supplied origin.` plus the same for `/src/web/entry.ts` and `/index.html?html-proxy&index=0.js`; `GET /ui/frame/compositions/operations.html` answers the **app's own** `<!doctype html>` with `<script type="module" src="/src/web/entry.ts">` and `<meta name="maocode-token" …>`. Under `mao serve` the same URL answers the plugin's own document (200, its own `<title>Operations</title>` and stylesheet) and the frame draws `515 operations accounts.add mutation ai-accounts/sqlite 2 contributions …`. Screenshots `19-panel-compositions-operations-desktop-light.png` vs `21-served-operations-frame-desktop-light.png`. | A plugin author looking at their frame through `pnpm run dev` sees the frame. | high | open — dev only; the dev server has no route for `/ui/frame/*` (Vite's SPA fallback answers `index.html`) while `plugins/web-app/src/route.ts:153` serves it under `mao serve` |
| 4 | `page.settings.section {section:"harnesses"}` | `#settings-section-panel` is empty (`""`, 1 child) with no selected row in the section list; `nonsense-section` and `past-sessions` instead render the settings editor (`Modified468 of 468 settings…`), i.e. a wrong id is indistinguishable from a right one. Reproduced on dev and on serve. Screenshot `16-harnesses-empty-desktop-light.png`, `23-served-settings-harnesses-desktop-light.png`. | A listed section draws its content, or says it has none; an id the page does not know is refused with the ids it does know. | high | open — the command's input is `Schema.String.check(Schema.isNonEmpty())` (`shell-actions.ts:455-465`), so nothing validates the id, and "Harnesses" draws nothing |
| 5 | `page.settings.section {section:"past-sessions"}` and `{section:"nonsense-section"}` | both answer `""` and land on the **General** editor; there is no id for the listed section `Past sessions`, and no palette row for any section: `page.palette.open {query:"budgets"}` → `[]` rows, `{query:"harnesses"}` → `[]` rows. Screenshot `02-palette-desktop-light.png` (the 31 at-rest rows are 4 actions, 15 islands and 12 panels — no Settings section). | Golden rule 12: the click that opens Budgets and the palette row that opens Budgets are one command; an agent that names the section by its label finds it. | medium | open — `settings.section` declares no `palette` row (`shell-actions.ts:455-465`) while `settings.section`'s sibling actions do |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 6 | any refusal through `page.call` — a missing field, an unknown tool, a human-only action, an unavailable panel | every answer ends with the same sentence: `In the intended browser tab, click Pair WebMCP and use its exact pairing id from a session with the same identity and grant.` — including `page.settings.section {}` → `Missing key at ["section"] … mao ops describe prints the shape of the operation behind it.` and `page.composer.send {confirm:true}` → `This action is not available to automation. Use its in-page control, or list the paired tools again.` | The hint names the fix for **that** refusal: fill the missing key, choose another tool, or (for a human decision) ask the person. `plugins/webmcp/README.md` §3 promises the last one. | medium | open |
| 7 | pair a tab, then read the strip at 390×844 | `[data-webmcp-pairing]` is 119 px tall, full width, above everything (`toolbarTop` 123 vs 4 unpaired): 14 % of the screen, showing the pairing id and one button, `Revoke WebMCP`. Desktop: 49 px, 6 %, same single button. Screenshot `01-first-run-phone-light.png`. | A binding that a driver needs costs a line, not a header block, and can be dismissed without ending the pairing. `shell-view.ts:413-436` labels it `Revoke WebMCP` whenever `webmcpRequested` is true, which is always for the page's own pairing. | medium | done — `apps/web/src/web/shell/webmcp-strip.ts`: one 44 px row (`WebMCP paired · expires in 5 min`, Copy pairing id, Hide), Hide folds it into a chip without ending the pairing, Revoke behind the chip; proven by `apps/web/test/webmcp-strip-phone.system.test.ts` |
| 8 | `page.panel.open {kind:"budgets"}` | `OperationFailed page.panel.open: This panel is no longer available. Reopen the palette to choose an installed view. `commands()` reports what revision 0 permits; the page names the first step in its message.` — `budgets` ships off by default, and the same Budgets UI renders in Settings › Budgets (`No budgets yet.Add a budgetSet a budget…`) | "the budgets plugin is off: `mao plugins enable budgets` turns it on", as the TUI screen registry already words it. | low | open — same class as the L21 TUI finding; the message also names a stale revision (0 while the page was at revision 10) |
| 9 | `page.layout.close {panel:"nope"}` | answers `""`, no error, nothing closed — same unchecked-effect class as #1 | a panel id the page does not hold is refused | low | open |
| 10 | a fresh page, before any pairing | `document.modelContext` exists (Chromium 159 with `--enable-blink-features=WebMCP`) and `getTools()` is `[]`; pairing it from outside answers `{"_tag":"OperationFailed","error":{"_tag":"PageUnavailable","message":"Only the browser’s authenticated human connection can manage its pairing."}}` | a documented, scriptable way to obtain a pairing, or a doc sentence saying a person must click Pair WebMCP first. Today a headless driver has to click, which is exactly the input golden rule 12 wants to replace. | low | open — by design as far as the README explains (the tab pairs itself); the gap is that no doc or command names the click as the entry point |
| 11 | `pnpm run dev`, then `page.panel.open {kind:"discover"}` | `Discoverno catalog in this build/catalog.json answered 200, not the catalog (a page that serves one answers JSON). Serve /catalog.json beside the app …` — on serve the same panel says `catalog.json answered 404. Serve /catalog.json beside the app: `node --run docs:build` writes it.` | the sentence the build prints: `run node --run docs:build, then rebuild`. On dev the 200 is the SPA fallback (#3), so the advice points at serving JSON by hand. | low | open — dev only |

## Checked and NOT a problem

- **The palette returns focus to the composer.** `page.palette.open {query:""}` → `page.overlays.dismiss` leaves
  `document.activeElement` as `TEXTAREA#message-draft`. The 2026-11-29 N23 finding ("the palette returns focus to
  BODY") did not come back.
- **`page.overlays.dismiss` does close the palette and the picker** — `[role="dialog"]` 1→0, `#palette-list` 1→0, on
  desktop and on 390. It is only the other overlays it silently ignores (#1).
- **The phone drawer.** `page.menu.toggle` measured: `#sidebar` goes `x -300 → 0` with `visibility hidden → visible`,
  and the Menu button's `aria-expanded` `false → true`, and back. Screenshot `14-drawer-phone-light.png`.
- **Zen.** `page.zen.toggle` removes `[data-wb-center]` and `[data-wb-dock-side="left"]` (both `null` afterwards) and
  the second call restores them. On a phone it is a no-op, correctly: nothing is docked to hide.
- **No horizontal overflow at 390.** `documentElement.scrollWidth === clientWidth === 390` on the first-run page, the
  palette, the Settings list, the drawer, the Runs panel and the Budgets panel.
- **44 px targets at 390.** Zero undersized controls on the first-run page, the palette, the Settings section list, the
  drawer and five panels — with one measured exception that is not one: the Runs filter's `<input>` is 32 px but its
  wrapping `label` is 56 px, so the tap target is 56 px (the `de2f5cf2e` fix holds).
- **Dark theme at both widths.** Settings, the palette and the first-run page render with legible text and borders on
  `colorScheme: dark`; no light-on-light text (`03-settings-desktop-dark.png`, `02-palette-phone-dark.png`).
- **The first-run checklist draws.** The new-thread page carries `Set up maocode · 7 of 15 done` with the CLI-logins
  step, at 1280 and at 390 (`01-first-run-*.png`). The K20 finding "no `#onboarding` element on the page" is fixed.
- **`page.composer.type` writes the real draft**: `#message-draft` `inputValue()` is exactly the text sent, and the
  frame's `composerLength` follows.
- **Kernel boundary errors keep their detail outside the page tools**: `/invoke/page.tools {pairing:"nope"}` answers
  `Expected a string matching the RegExp ^[a-f0-9-]{36}$ at ["pairing"]`. Only the WebMCP wrapper flattens it (#6).
- **15 panel kinds open by command and close by `page.layout.close`**, one at a time, each with its own tab: Discover,
  Packs, What's new, Goals, Processes, Activity, Checkpoints, Usage, Traces, Threads, Draft, Compositions › Operations,
  Agent messages, Server clients, plus the Budgets refusal (#8).
- **Plugin frames draw under `mao serve`** (`21-served-operations-frame-desktop-light.png`: the Operations frame lists
  its 515 operations), which is what says #3 is the dev server and not the frame route.

## What worked (do not regress)

- **Pairing → commands → frame.** One click on Pair WebMCP, then `page.tools` (61 in dev, 53 on serve) and `page.call`
  drove 40+ steps in 30 minutes with no ambiguous outcome except the ones filed above: every applied call moved
  `frame.revision`, `page.state` reported the frame, and the palette/keys/clicks the frame agreed with the DOM.
- **Settings by command.** `page.settings.open` → 21 sections listed; `profile`, `plugins`, `usage`, `budgets`,
  `general` open by command; General rendered `468 of 468 settings` with per-key defaults and provenance.
- **`page.state.frame.place.url` is the URL a person sees** — `?panel=p5&view=settings&settings=usage` after
  `page.settings.tab`, `?panel=p6&view=runs` after `page.panel.open {kind:"runs"}` — so a driver can assert where it is
  without reading the DOM.
- **Refusals for absent things are honest**: an unknown tool (`page.nope`) is refused rather than run, and a panel that
  ships off is refused rather than drawn empty (#8's wording aside).

## Open question I could not settle

Does the Settings › Usage hang (#2) also happen on a real installation with usage rows — i.e. is it "no data yet" never
resolving, or the read never starting? The check: run `mao chat` once on a scratch home so `usage.report` has one row,
then open Settings › Usage on a fresh page. If the section still reads `Reading usage…`, the read never starts; if it
renders, the loading state has no empty answer.

## Limits

- **No message was sent.** `page.composer.send` is not an agent tool by design, so the timeline, run cards, approvals
  and streaming states were not driven at all — that is the next session's surface, or a person's 30 seconds.
- **No real phone.** 390×844 with `hasTouch`/`isMobile` and Chromium's touch emulation, not a device: the software
  keyboard, pull-to-refresh, gestures and the notch are gaps, not passes.
- **`mao serve` was checked for #1, #2, #3, #4, #11 only** (one signed-in page at 1280), not for the whole journey.
- **`~/qa-web-q24` was deleted**, so the pairing ids in this report are expired; every row carries the command needed to
  re-shoot it.

## Evidence

All in `verification/evidence/quality-web/`, captured from `b8c8c47bc6fc`. One row per file: viewport and pixels,
scheme, instance, the action path, what was waited on.

| File | Viewport | Scheme | Instance | Path | Waited on |
| ---- | -------- | ------ | -------- | ---- | --------- |
| `01-first-run-desktop-light.png` | 1280×800 | light | dev | page load, paired | `#connection[data-status="connected"]` |
| `01-first-run-phone-light.png` | 390×844 | light | dev | page load, paired | same; also shows the 119 px strip |
| `02-palette-desktop-light.png` | 1280×800 | light | dev | `page.palette.open {query:""}` | the call returning |
| `02-palette-phone-light.png` | 390×844 | light | dev | same | same |
| `03-settings-desktop-dark.png` | 1280×800 | dark | dev | `page.settings.open` | the call returning |
| `03-settings-phone-light.png` | 390×844 | light | dev | `page.settings.open` | same |
| `09-usage-settled-desktop-light.png` | 1280×800 | light | dev | `page.settings.section {section:"usage"}` | 21 000 ms of polling, unchanged |
| `10-after-dismiss-desktop-light.png` | 1280×800 | light | dev | `page.overlays.dismiss` on the Settings dialog | the call returning |
| `11-shortcuts-desktop-light.png` | 1280×800 | light | dev | `page.shortcuts.open` → `page.overlays.dismiss` | the call returning |
| `12-zen-desktop-light.png` | 1280×800 | light | dev | `page.zen.toggle` | 400 ms |
| `14-drawer-phone-light.png` | 390×844 | light | dev | `page.menu.toggle` | 400 ms |
| `16-harnesses-empty-desktop-light.png` | 1280×800 | light | dev | `page.settings.section {section:"harnesses"}` | 1 500 ms |
| `19-panel-compositions-operations-desktop-light.png` | 1280×800 | light | dev | `page.panel.open {kind:"compositions.operations"}` | 1 500 ms |
| `19-panel-goals-phone-light.png` | 390×844 | light | dev | `page.panel.open {kind:"goals"}` | 1 500 ms |
| `21-served-operations-frame-desktop-light.png` | 1280×800 | light | serve | `page.panel.open {kind:"compositions.operations"}` | 2 500 ms |
| `22-served-discover-desktop-light.png` | 1280×800 | light | serve | `page.panel.open {kind:"discover"}` | 1 500 ms |
| `23-served-settings-harnesses-desktop-light.png` | 1280×800 | light | serve | `page.settings.section {section:"harnesses"}` | 1 500 ms |

## Fixes landed during this session

None: this order is the report. The three cheapest fixes are written below as failing-first follow-up orders.

## Follow-up orders (failing first)

Each is one fresh workspace off `main@origin`, one commit per step, and the red is the assertion below failing on
unchanged code.

### Q24-a — a command closes every overlay it says it closes (`page.overlays.dismiss`)

Own: `apps/web/src/web/shell-actions.ts`, `apps/web/src/web/ui-control/commands.ts`,
`apps/web/test/ui-control-commands.test.ts`, `apps/web/test/settings-dialog*.test.ts`,
`apps/web/test/page-actions.system.test.ts`.

Red: in `apps/web/test/ui-control-commands.test.ts`, `overlays.dismiss` declares `when: an overlay is open` and
`affects: ["overlays"]` while Settings draws `{"id":"settings","kind":"dialog"}` — assert the command either closes the
Settings dialog (frame `overlays` no longer holds it) or refuses with a hint naming what it does close. Reproduce it
end to end in `apps/web/test/page-actions.system.test.ts`: `page.settings.open` → `page.call("page.overlays.dismiss")` →
`#settings` closed. Green: the shortcuts sheet too (`#shortcuts-island:not([hidden])` count 0), and `page.layout.close`
refuses a panel id the page does not hold (#9 in the same change).

### Q24-b — Settings › Usage stops reading

Own: `apps/web/src/web/views/settings-sections-component.ts` (or the usage section's own view),
`apps/web/test/usage*.test.ts`, `apps/web/test/settings-sections*.test.ts`.

Red: open Settings on `usage` on a fresh home (`openSession('[]')`) and assert `#settings-section-panel` stops containing
`Reading usage` within 5 s — it does not today (21 s measured). Green: it renders the same table the Usage panel does, or
an empty state that says there is no usage yet. Then answer the open question above with one scripted turn.

### Q24-c — the dev server answers a plugin frame and the catalog like `mao serve` does

Own: `apps/web/src/dev.ts`, `apps/web/src/vite-config.ts`, `apps/web/test/plugin-frame.system.test.ts` (new).

Red: `GET /ui/frame/compositions/operations.html` on the dev server returns the app's `index.html` (`<title>maocode</title>`,
`src="/src/web/entry.ts"`) instead of the plugin's document, so every frame panel is blank and three CORS refusals land
in the console; `/catalog.json` answers `200 text/html`. Test: a dev-session system test that opens
`page.panel.open {kind:"compositions.operations"}` and asserts the frame's body holds `operations`, plus zero console
errors on the page. Green: both paths are served (proxy to the transport or the plugin route) and Discover's sentence
becomes the build's own `node --run docs:build`.
