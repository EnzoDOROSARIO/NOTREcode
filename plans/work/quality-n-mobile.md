# QA report — web at 390 px, Linux (quality-n-mobile, N23)

Date 2026-11-29, 20:55–21:15 UTC. Build under test: this worktree at `fb8f6567` (`main@origin`), driven from source
(`node apps/web/src/dev.ts --port 7398 --home <scratch> --project <scratch>`, Vite + kernel in one process) with the
scripted model (`MAOCODE_SCRIPTED_MODEL`, `[]` turns: no provider, no tokens). Scratch home
`/home/emi/qa-n23-home.q3E7N0`, scratch project `/home/emi/qa-n23-proj.0uxDXM`, plugins on for the session:
`drop, members, spaces, goals, runs, watchtower, processes, drafts, discovery, budgets`.

Isolation: `~/.maocode` untouched (nothing in the session read or wrote it); no `mao serve` was started, so the live
`:7340` server was never contacted; port 7398 was free before the session (`ss -ltn` reported none).

The surface: the panels the order names, opened from ⌘K/Ctrl+K in the palette (the rail lists only Threads, Usage,
Traces and New thread on a phone), plus the ones that landed since the last two sessions — **Drops, Spaces, Goals,
Runs, Drafts, Processes, Watchtower, Notifications, Discover** and the **first-run card**. Each was opened at 390×844
with Chromium touch emulation (`isMobile`, `hasTouch`), shot in light and (for the panels) in dark, measured, and where
it has an action, the action was done once: a first message in a new thread, a real process started and stopped, a run's
`Open trace` pressed, the setup card's `Skip for now` pressed, the drawer opened and closed, a failed run's notification
read. Four error streams were collected on every page: `console` errors, `pageerror`, request failures, and responses
`>= 400` — all four were empty everywhere except the deliberate `ModelError` below.

## Major (ranked worst first)

| #   | Step                                                                     | What happened (verbatim, trimmed)                                                                                                                                                                                                                                            | What a user expects                                                                     | Severity | Status                                                                                             |
| --- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| 1   | ⌘K → `Open Discover` on a fresh home                                     | `no catalog in this build` / ``/catalog.json answered 200, not the catalog (a page that serves one answers JSON). Serve `/catalog.json` beside the app: `node --run docs:build` writes it.`` and below it a bare list of plugin names with `on`/`off` floating at the right edge | Discover says what it is for; a missing catalog is a quiet note, not the panel's first content, and the next step is not a repo build command | high     | **open** — `apps/web/src/web/views/discover-panel.ts`, web-design (outside this order's Own)        |
| 2   | ⌘K → `Open Runs`, look at the filter field                               | measured `#runs-filter` **32 px** tall at 390 px (44 in the drawer next to it); in dark it draws as a system-grey browser field against the panel's tokens                                                                                                                   | `DESIGN.md` “Phone” rule 2: 44 px for every control under a finger                       | high     | **fixed — `plugins/runs/src/ui/runs.ts`** (`phoneTargets`), test `plugins/runs/test/ui-phone.effect.test.ts` |
| 3   | ⌘K → `Open Processes`, touch the Start form's fields                     | measured `#process-name` and `#process-command` **32 px** tall at 390 px                                                                                                                                                                                                       | the same 44 px rule                                                                     | high     | **fixed — `plugins/processes/src/ui/processes.ts`** (`phoneTargets`), test `plugins/processes/test/ui-phone.effect.test.ts` |
| 4   | ⌘K → `Open Goals` (fresh home), then `Open Spaces`                        | `No goal yet: `mao goals create --objective "…"` starts one, or ask the agent for a long-running objective.` — no button, no field; `#goals-panel button` count 0. Spaces: `No space yet: `mao spaces create "Launch" --team` makes one on the host, and its pages appear here.` | on a phone, where there is no terminal, the panel itself can make the first one          | medium   | **open** — `plugins/goals/src/ui/goals.ts`, `plugins/spaces/src/ui/spaces.ts`; a create flow is a feature, not a polish fix, so it needs its own order |
| 5   | with the Runs panel open, Ctrl+K, then Escape                             | `document.activeElement` after the close is `BODY`, not the control that opened the palette; same after closing a panel tab with its `Close …` button                                                                                                                          | focus returns to where the person was (`DESIGN.md` “Keyboard first”)                     | medium   | **open** — the palette/shell (`apps/web/src/web/main.ts`), web-design                              |
| 6   | any panel open, look at the tab strip                                    | `nav` holds 581 px of tabs in a **382 px** scroller at 390 px, so the fourth tab shows as `Tra` cut mid-word; nothing marks the strip as scrollable (`overflow-x: auto` only)                                                                                                  | the strip says there are more panels, or the active one is scrolled into view            | low      | **open** — the dock/shell (`packages/docklayout`, `apps/web/src/web`), web-design                  |

## Minor

| #   | Step                                                    | What happened (verbatim, trimmed)                                                                                     | What a user expects                                        | Severity | Status                                                                       |
| --- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------- | ---------------------------------------------------------------------------- |
| 7   | Processes: start `sleep 60`, then `Stop`                | row reads `qa-phone stopped` / `Stopped by request.` and still offers `Stop` next to `Restart`                          | a stopped process offers `Restart`, not `Stop`              | low      | **open** — `plugins/processes/src/ui/processes.ts` (in Own; not fixed here)   |
| 8   | a failed run (`ModelError: scripted failed…`), `Open Notifications` | `Run failed: agent.turn` / `Failed` / `2m` and the model error text — the row has no control to open the run or thread | the notification takes you to what failed                   | low      | **open** — the notification centre (`plugins/inbox/src/center`, view in `apps/web`) |
| 9   | first message with a scripted model that has no turns    | `ModelError: scripted failed: Invalid user input: script exhausted after 0 turns; … configure a fallback chain starting with scripted/default in models.fallbacks.` | a failed turn page names a next step a person can take; this one is a fixture artifact, kept here so the string is not re-filed | low      | **not a product bug** — the scripted provider, by design                      |

## Checked and NOT a problem

- **No sideways pan anywhere.** `documentElement.scrollWidth === clientWidth === 390` on all nine panels, the drawer,
  the palette, the thread view and the setup card. The elements whose `right` measured past 390 (464, 589, 633, 765) are
  sibling panels inside the dock's own scroller, not page overflow.
- **Every rail, drawer and tab control is 44 px.** The drawer pass found **0** interactive elements under 44 px, and the
  tab strip's `Close …` buttons measure 44×44.
- **The first-run card is not hidden by the composer.** Card bottom `629` and composer top `629`: they touch, and the card
  scrolls its own 484 px lane (`scrollHeight` 1132); nothing is unreachable. The first-run card in the 2026-11-28 report
  that "never draws" does draw on this build.
- **Dark scheme is complete on the panels.** Both `theme-color` metas switch together (`#f4f4f5` light, `#0f0f10` dark),
  and `390-dark-{runs,goals,drops,notifications}.png` show no light-on-light or missing-surface bug.
- **A real action from the panel works at 390.** `Started qa-phone.` then `Stopped qa-phone.` / `Stopped by request.`,
  with the row's `Logs`, `Details`, `Restart` intact; the runs panel's `Open trace` answered its tracing-off notice and
  navigated nowhere (correct, tracing off on a fresh home).
- **The notification centre receives live notifications.** A failed turn produced `Run failed: agent.turn` in the panel
  without a reload.
- **Empty states name their next step.** Drops, Spaces, Goals, Runs, Drafts and Processes each print the command or the
  button that fills them (`Nothing arrived yet: a drop lands here the moment someone sends you one, without a reload.`),
  which is what the 2026-11-28 sessions asked for.
- **The composer's busy state clears.** The `Stop` control seen during a live turn is gone after a reload (measured
  controls: `Attach files`, `Send` disabled, no stop), so the earlier “stuck busy” suspicion did not reproduce.

## What worked (do not regress)

- The phone header: title truncated to one line with the drawer button, model chip and thread menu on the first row and
  the panel controls wrapped under it, exactly as `DESIGN.md` “Phone” rule 7 describes.
- Palette at 390: 33 rows, each one line, `#palette-input` focused on open; every panel above is one typed word away.
- Dwelling in one panel does not move another: a second Drops/Spaces/Runs instance keeps its own filter and its own box.
- Four error streams empty on 6 page loads and 12 panels — no console errors, no `pageerror`, no failed request, no
  response `>= 400`.

## Limits

- **Chromium touch emulation only.** `~/.cache/ms-playwright` on this box holds `chromium-1255` and no WebKit, so the
  WebKit half of the order ("where it launches") could not run; `npx playwright install webkit` would be needed.
- **No real phone and no software keyboard.** The work order's "phone keyboard over the composer" cannot be reproduced
  by emulation: it is listed as a gap, not a pass. Pull-to-refresh, tap delay, sticky hover and the safe-area insets are
  likewise unverified on hardware.
- **Drops with a recipient** needs a second participant's token (the system test writes one), so only the empty inbox and
  its two tabs were driven here.
- **No desktop 1280 cell**: this session is the phone pass the order asks for; the 1280 rendering of these panels is
  covered by their own `*.system.test.ts` files.
- The scratch home, project and the dev process were deleted/stopped at the end; the shots live in `~/qa-n23/shots/`
  (machine-local, not committed).

## Evidence

Every row points at a named shot in `~/qa-n23/shots/`. All are 390×844 CSS px, `deviceScaleFactor 1`, Chromium 1255
headless, light scheme unless the name says `dark`; the seed is the `[]` scripted model; the settled-state wait was 1.5 s
after each open (6 s after boot, 12 s after a send), and the commit under test is `fb8f6567`.

| Shot                         | State                                             |
| ---------------------------- | ------------------------------------------------- |
| `390-landing.png`            | fresh home, first-run card and composer           |
| `390-strip.png`              | the tab strip, fourth tab cut                     |
| `390-menu.png`               | the drawer                                        |
| `390-palette.png`            | ⌘K, 33 rows                                       |
| `390-{drops,spaces,goals,runs,discover,notifications,watchtower,processes,draft}.png` | each panel opened from the palette |
| `390-dark-{runs,goals,drops,notifications}.png` | the same panels, `prefers-color-scheme: dark` |
| `390-thread-answered.png`    | a first message sent, the failed turn's card      |
| `390-runs-{with-row,opened-trace}.png` | the run row, and the tracing-off notice  |
| `390-processes-{filled,started,stopped}.png` | the Start form, a running process, a stopped one |
| `390-{runs,processes}-fixed.png` | after this report's two fixes, controls at 44 px |

## Fixes landed in this session

| Finding | Change id            | Commit                                  | What changed                                                                                                    |
| ------- | -------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 2       | `plugins/runs/src/ui/runs.ts`        | fix(runs): give the panel's filter field a 44 px phone target        | the panel carries `phoneTargets`, so the filter field and `Refresh` are 44 px under a finger; the test asserts the rule is applied |
| 3       | `plugins/processes/src/ui/processes.ts` | fix(processes): lift the Start form's fields to 44 px on a phone  | the same rule on the panel, so `Name` and `Command` are 44 px; same shape of test                    |

Both tests were red on unchanged code with an assertion failure naming the missing class
(`toHaveAttribute("class", /m0id9b u9ozd3/): its "class" attribute is "1f29p40 lh3u0m s75lsl ds1qgs"`), and the fix was
measured in the live page afterwards: `#runs-filter` 44, `[data-runs-refresh]` 44, `#process-name` 44,
`#process-command` 44 at 390 px.

## Open question I could not settle

Whether the first-run card's lane should scroll under the composer or above it: at 390 px the card's bottom edge and the
composer's top edge are the same number (629), so a person cannot tell whether the card is clipped or finished. The check
that settles it is a real phone with the software keyboard open — if the keyboard resizes the lane (`interactive-widget=
resizes-content`), the card either scrolls correctly or loses its last step.
