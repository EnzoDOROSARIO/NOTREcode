# Quality session — mobile web at 390 px (K22)

2026-11-29. Build under test: this branch's `main@origin` tip `2c03ed4e`, run from its own worktree through the
verify-maocode harness (`node verification/src/scratch/main.ts up`), so the app is the real Vite dev entry
(`apps/web/src/dev.ts`: kernel, transport, web) on its own scratch `MAOCODE_HOME` (`/tmp/maocode-verify-*`) with the
scripted model: no provider account, no token spent. Two instances: one with scripted turns (`demo_write` then
`Saved.`) for the approval card, one on a fresh home for the first-run landing. Chromium 1.65.1 headless at
**390 × 844**, `isMobile` + `hasTouch`, `reducedMotion: reduce`, own context per state. WebKit 1.65 did not launch on
this host (`Host system is missing dependencies to run browsers`), so every finding is Chromium emulation.

`~/.maocode` was never read or written, and the live `mao serve` on :7340 was never contacted; every screenshot and
measurement below is from a scratch home and an ephemeral port.

## Blockers

None.

## Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | Settings › Plugins on a phone, measure `#plugin-toggle-threads` | `{"w":24,"h":24}` inside a `li` 60 px tall; `labelFor: null`, the row's own button is "threads details" | Turning a plugin off with a thumb is a 44 px target | major | fixed — this branch, `apps/web/test/phone-plugins.system.test.ts` |
| 2 | Type a five-line draft in the composer at 390 | `draft {top:344,bottom:682,h:338}`, `composer {top:335,bottom:743,h:408}` of an 844 px viewport; the page above it is cut mid-sentence | The draft grows a little; the conversation stays readable | major | open — composer is the Opus Effect UI thread's file (`views/composer-*`) |
| 3 | Open three panels, then read the switcher | strip `{left:52,right:386,scrollWidth:686,clientWidth:334,scrollLeft:0}`; `Traces {left:328,right:412}`, `New thread {left:460,right:577}` | Every open panel is reachable and closable where it is drawn | major | open — `packages/docklayout/src/**`, the Opus thread's files |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 4 | Open Settings on a phone, read the section list | `Plugins` drawn twice: the group heading `[data-settings-group="Plugins"] h3` and then the section row `role=tab "Plugins"` | One row per destination | medium | fixed — this branch, same test |
| 5 | Fresh phone load, press Tab until the composer has focus | 27 presses: 8 switcher tabs and closes, Menu, model chip, Commands, Threads search/sort/filter, new thread, project, two thread rows and their ⋯, the setup card's step | The composer is one Tab or two from the top of the page | medium | open — shell/docklayout order |
| 6 | Open the drawer, look at its foot | a bare green dot: `#connection[data-status="connected"]`, its only text is `sr-only` | A labelled status, or nothing | low | open — `apps/web/src/web/main.ts` |
| 7 | A thread with two turns on a phone | `Share as draft` under every message (the hover control, always shown under `touch`/`phone` per DESIGN.md Phone 5) | Message controls where a finger can reach them, not noise on every row | low | open |

## Checked and NOT a problem (with the measurement)

1. **Sideways pan**: `documentElement.scrollWidth − clientWidth = 0` on the landing, on a resumed thread, on all 21
   Settings sections, and on the Threads, Usage, Traces and Notifications panels. A 200-character unbroken URL in a
   sent message wraps with no pan and no scroller inside `#messages`.
2. **44 px targets**: every visible control on the landing, the approval card (`Reject` 62 × 44, `Approve` 76 × 44),
   the drawer, the thread list rows (44), the thread actions menu (rows 44, menu inside the viewport: right 372,
   bottom 575), the switcher items (44), the Settings section rows (44) and every Settings section body — apart from
   finding 1. The `#config-modified` checkbox is 18 px inside a `label` 84 × 44, and `#webmcp-polyfill` 20 px inside a
   `label` 350 × 44: both are 44 px targets already.
3. **The approval card is not under the composer**: card `bottom 601`, composer `top 718`; `Needs approval` names the
   parked run, the timeline scrolls to the card (the fix in `thread-panel.ts:182` holds on a phone).
4. **The setup card's copyable command is a scroller, not a clip**: `clientWidth 292`, `scrollWidth 396`,
   `overflow-x: auto`, `display: block`, and `scrollLeft = 60` sticks — DESIGN.md Phone 4 as written.
5. **Platform layer**: `-webkit-tap-highlight-color: rgba(0,0,0,0)`, `overscroll-behavior: none` on `html`, viewport
   `width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content` (no
   `user-scalable=no`), `theme-color` per scheme, `color-scheme: light dark`, composer textarea `font-size: 16px`.
6. **The Settings sheet traps focus**: 22 Tab presses cycle five controls inside `<dialog id="settings">` without
   leaving it (`settings-expand`, `settings-as-tab`, the close button, `settings-filter`, `settings-section-0`).
7. **Menus fit**: the composer's `/` list, its `@` list, the palette, the thread actions menu and the wake menu all
   open inside 390 px with 44 px rows.
8. **`Escape` closes the drawer** (`[data-sidebar="closed"]`), and Settings closes on the second Escape.

## What worked (do not regress)

- A first message from a fresh phone: the composer sends, the scripted turn answers, the tool row parks on
  `Needs approval`, `Approve` resumes the run and `Saved.` arrives — no page errors, no failed request, no ≥ 400.
- The phone landing lists every thread above the composer and a row resumes that thread in the same tab.
- The drawer holds New thread, the thread rows, Notifications, Pair WebMCP, theme and Settings; every row is 44 px.
- All 21 Settings sections open as a pushed panel with a 44 × 44 `‹ Back`, 16 px inputs, and no sideways pan.
- The switcher opens and closes Threads, Usage and Traces one panel at a time.
- `Control+K` opens the palette on a phone and its rows are 44 px.
- Four evidence streams (`console` errors, `pageerror`, `requestfailed`, `status ≥ 400`) are empty for every state
  above; the only console output is `[foldkit] Slow view` warnings from the dev build.

## Open question I could not settle

A real phone's software keyboard and safe areas cannot be produced here: emulation reports
`env(safe-area-inset-bottom) = 0px`, so the composer's safe-area padding and its `100dvh` behaviour with the keyboard
raised are unproven. The check: open the app on hardware (iOS Safari and Android Chrome), focus the composer, and
confirm the send button stays above the keyboard and the timeline keeps a scrollable height.

## Fixes landed in this session

| Finding | Test (failing first) | What changed |
| ------- | -------------------- | ------------ |
| 1 | `apps/web/test/phone-plugins.system.test.ts` — measured 24 × 24 before the change | `views/plugin-manager-component.ts`: the check is wrapped in a `label` that is the 44 px target on a phone (`switchTarget`); the check itself stays 18 px (24 on a phone) |
| 4 | same test — `[data-settings-group="Plugins"] h3` counted 1 before the change | `views/settings-sections-body.ts`: a group named after one of its own rows draws no heading |

Evidence committed next to the feature: `apps/web/artifacts/phone-plugins-00-desktop.png`,
`-01-list.png` (the single `Plugins` row), `-02-phone.png` (the 44 px switches), refreshed with
`MAOCODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/phone-plugins.system.test.ts`.

Gates on this workspace: `pnpm exec vitest run apps/web/test/phone-plugins.system.test.ts` (green),
`pnpm exec vitest related` on both changed views (12 files, 88 tests, green), `node --run typecheck`,
`node --run lint`, `node --run fmt:check`, `node --run regen -- --check`, `node --run features:check`.
