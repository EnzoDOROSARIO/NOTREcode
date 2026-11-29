# QA report — web at 390 px, the plugin panels (L22, `imp-l22-quality-panels`)

2026-11-29. Surface: the web UI on a phone, Chromium touch emulation at 390×844, light and dark. Host: this Linux box
(x86_64, 16 cores, WSL2). Build: `main@origin` `63c7b7f1`, `node apps/cli/build.ts --no-binaries` (one bundle for the
before pass, one for the after pass; nothing else changed between them).

Scratch state: `MAOCODE_HOME=$HOME/qa-gl22/home`, project `$HOME/qa-gl22/proj`, `mao serve --port 7398` bound to
loopback (never 7340). Isolation proof: `~/.maocode` was never opened by this session — every command exported
`MAOCODE_HOME`, the served home is the scratch one, and the process started here is the only `mao serve` on 7398; it was
stopped at the end. Seeded through the CLI, not the UI: one thread (`Mobile panel pass`), one offline-fallback turn
which left run `1b7258d9-…`, goal `918cbd5a-…` (`active · round 0/20`), process `qa-ticker` (running), and the `drop`
plugin enabled. No model account was signed in; no token was spent.

Driven by Playwright 1.65.1 chromium (`isMobile`, `hasTouch`, deviceScaleFactor 2), one fresh context per panel, each
panel opened from the ⌘K palette row (`Open Packs` … `Open Processes`) or the rail, then one action taken inside it.
Every panel page was checked for `console` errors and warnings, `pageerror`, failed requests and responses ≥ 400, and
measured: `documentElement.scrollWidth - clientWidth`, every visible control's box, and every element past the right
edge.

## Major

| #   | Step                                                                 | What happened (verbatim, trimmed)                                                                                                                                          | What a user expects                                                            | Severity | Status             |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------- | ------------------ |
| 1   | ⌘K → `Open Runs`, measure the filter field                           | `#runs-filter` 358 × 32 px at 390: a bare `<input type="search">` with no class of its own, so the browser's own 32 px box is the touch target                            | Every control is a 44 px target on a phone (`DESIGN.md`, “Phone” 2)            | high     | fixed — `L22 fix 1` |
| 2   | ⌘K → `Open Processes`, measure the Start form                         | `#process-name` and `#process-command` 328 × 32 px at 390, same bare box                                                                                                   | Same                                                                           | high     | fixed — `L22 fix 2` |
| 3   | ⌘K → `Open What's new`                                               | the panel draws one line and nothing else: `OperationDenied: plugins.whatsNew is not exposed by this server — Add plugins.whatsNew to server.expose with \`mao config set server.expose '["@default","plugins.whatsNew"]'\`, or call it in-process.` | The notes of the plugins this installation runs, or “nothing new” with the reason | high     | open — the exposure, not the view |
| 4   | ⌘K → `Open Watchtower`, press `Scan now`                              | `OperationDenied: watchtower.scan is not exposed by this server …` above the content; the empty state below is right (`No project is watched yet: add one under Settings › Plugins › watchtower`) | Pressing the panel's own action works, or the action is off until it can       | medium   | open — the exposure, not the view |

## Minor

| #   | Step                                                       | What happened (verbatim, trimmed)                                                                                                                                                                            | What a user expects                                                              | Severity | Status                        |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | -------- | ----------------------------- |
| 5   | open Runs, the Packs preview form, the Processes Start form | the fields are the browser's own box at every width, not the design's: `#runs-filter` 887 × 27 px and 13 px text at 1280, square corners, no `bg-raised` / `border-strong` (moved 27 px this pass: `Filters` in `apps/web/src/web/views/*` have a class, plugin islands' inputs have none) | `DESIGN.md`, “Components”: one height per size, `bg-raised` + `border-strong`, the 16 px phone text | medium   | open — needs a shared field class in `packages/web-plugin/src/design.ts`, outside this order |
| 6   | open six panels, look at the strip                          | the dock tab strip is a 334 px window onto 1838 px of tabs and the active tab can sit outside it: `Traces` at x 333…420, its close × at 420…464, so a panel opened from the palette lands off-screen until the strip is swiped. `DESIGN.md` “Phone” 1 says a phone shows one layout area and the switcher lists the panels, not a strip | The panel I just opened is on screen                                              | medium   | open — shell (`apps/web/src/web/main.ts`), web-design own |
| 7   | ⌘K → `Open Packs`, press the tab's ×                       | panel closes, `document.activeElement` is `<body>`: focus is not returned to the tab or the palette                                                                                                         | Focus goes back where it came from, as the sheet rule does elsewhere             | medium   | open — shell                  |
| 8   | keyboard only at 390, `Tab` from the top                    | the first stops are the strip's per-tab close buttons, one per open panel (`Close Threads`, `Close Usage`, `Close Traces`, `Close New thread`, `Close Packs` …), before the panel's own controls               | The focused panel's content is reachable without six tab stops first             | low      | open — shell                  |
| 9   | ⌘K → `Open Packs` three times                              | three Packs panels: ids `p5`, `p6`, `p13`, each with its own `Close Packs`. `packs` and `whats-new` set no `multiple`, so the contract default (`true`) applies                                                                                                                  | One Packs panel: the second open focuses the first                               | low      | open — `plugins/plugin-manager/src/ui-metadata.ts` (not `src/ui/**`) |

## Checked and NOT a problem

- **No sideways pan** on any of the seven panels: `documentElement.scrollWidth - clientWidth` is `0` on Packs, What's
  new, Watchtower, Drops, Runs and Processes at 390, in both schemes, and after acting (a Packs preview, a Watchtower
  scan, a Runs filter, a Drops box switch, a Processes log pane).
- **Long ids wrap** instead of pushing the panel: `1b7258d9-a063-430a-ac67-d7a6fd4513e2` and its fact line wrap inside
  the card (`overflowWrap: 'anywhere'`), and the log pane scrolls inside its own `<pre>`.
- **The other controls were already 44 px**: `Preview`/`Install` 73×44 and 61×44, `Open trace` 186×44, `Refresh`
  140×44, `Stop`/`Restart`/`Logs`/`Details` 44 tall, the Drops `Inbox`/`Sent` 44. Every `buttonClasses` variant carries
  the phone floor, so only the bare fields were short.
- **The chips are 44 px in source** (`plugins/{keep-awake,watchtower}/src/ui/chip.ts`, `minHeight: '44px'` on a pill
  with `paddingInline: 1.75`), and each draws nothing rather than an empty pill when it has nothing to say.
- **No zoom on focus**: every field measured 16 px text at 390 (`fontSize: '16px'`), so the input-zoom defect cannot
  fire; the page's `viewport` keeps zoom enabled.
- **The palette works under a finger**: rows are 44 px, typing filters (`Open Packs` first, then the six `Packs:*`
  operations), and the dialog stays inside the viewport.
- **Dark and light measure the same**: 44 × 358 for the Runs filter and 44 × 328 for both Processes fields in both
  schemes after the fix; nothing shifted at 1280 (the phone rule is a `@media (max-width: 767px)` condition).
- **The panels keep their own state**: two Runs panels filter independently (`plugins/runs/test/ui.effect.test.ts`
  covers it), and the panel a link names is the panel that opens.

## What worked (do not regress)

- Seven plugin panels open from ⌘K at 390 and render: Packs (built-in pack list, Preview → the change plan, Install →
  a confirmation), What's new (error only, finding 3), Watchtower (sources, the empty state, the two lists), Drops
  (Inbox/Sent tabs, empty state with recovery), Runs (one row, filter, Refresh, `Open trace`), Processes (the running
  `qa-ticker` row, Stop/Restart/Logs/Details, the Start form), Goals (the one active goal, its phase and round count).
- The four evidence streams were empty on every panel page of the after pass: no console error or warning, no
  `pageerror`, no failed request, no response ≥ 400.
- A panel opened from the palette lands focused on the panel it names (`?panel=p20&view=runs`), and its URL carries the
  kind, so a link from another device resolves to a panel of the same kind.

## Limits

- **Emulation, not hardware.** Chromium's touch emulation cannot show the software keyboard covering a field, IME and
  autocorrect behaviour, the tap highlight, pull-to-refresh, or a finger's real hit testing. Everything above is a
  measured box, not a feel.
- **The keep-awake chip never drew**: `mao keep-awake` answered `Nothing holds it: no run, fleet command or test run is
  in flight here`, so its popover and its target are verified in source only, not driven.
- **The Watchtower chip never drew** either: it renders only while a scan found commits the last report lacks, and no
  project is watched on this home.
- **Nothing to drive for Deliverables and Reviews**: neither exists as a panel kind on this revision — `mao ui
  contributions` lists `runs`, `packs`, `whats-new`, `goals`, `drop` and the non-plugin kinds, and `plugins/reviews`
  ships operations and scenes but no panel. L10's Spaces panel is not on `main` either (no `plugins/spaces/src/ui`).
- **The before screenshots were overwritten** by the post-fix pass of the same script. The durable before evidence is
  the red test output (see below) and the measured boxes in the tables; the after shots are `$HOME/qa-gl22/shots/fix-*`.

## Fixes

| Finding | Test (red first)                                            | What changed                                                                                                                                                                        |
| ------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1       | `plugins/runs/test/ui-phone.effect.test.ts`                  | `plugins/runs/src/ui/runs.ts`: the panel root carries `classes(settingsPanel, phoneTargets)`, so the preset's phone rule lifts `#runs-filter` from 32 px to 44 px at 390             |
| 2       | `plugins/processes/test/ui-phone.effect.test.ts`             | `plugins/processes/src/ui/processes.ts`: the same on the Processes panel, so `#process-name` and `#process-command` are 44 px at 390                                                 |

Red, on unchanged code (`pnpm exec vitest run plugins/{runs,processes}/test/ui-phone.effect.test.ts`):

```
Error: HtmlScene.expect([id="runs-panel"]).toHaveAttribute("class", /(?:^|\s)m0id9b u9ozd3(?:\s|$)/): its "class"
attribute is "1f29p40 lh3u0m s75lsl ds1qgs"
  <input id="runs-filter" data-runs-filter="" type="search" aria-label="Filter runs" …>
```

Green after: both files pass (2 tests), and the browser at 390 measures `#runs-filter` 358 × 44 and `#process-name` /
`#process-command` 328 × 44 in light and dark, with no target under 44 px left in either panel and no page overflow.

## Handoffs

- Findings 3 and 4 are an exposure question (`server.expose` for `plugins.whatsNew` and `watchtower.scan`), not a view
  bug: the plugin the panel reads from cannot be called by its own island on a default installation.
- Finding 5 wants one shared field class next to `phoneTargets` in `packages/web-plugin/src/design.ts`, then the three
  plugin panels swap it in; outside this order's `Own:` list.
- Findings 6–8 belong to the shell (`apps/web/src/web/main.ts`), which the web-design orders own.
- The skill's own index row (`.agents/skills/quality-session/references/last-sessions.md`: the new row and the moved
  “Next session starts at” line) is outside this order's `Own:` list and still to add; the anchor to move is
  `5c6f6e96cda1`.
