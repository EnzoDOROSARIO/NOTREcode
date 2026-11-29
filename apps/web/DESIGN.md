# maocode web: design language

The rules every view follows. Values live in [`packages/design/src/preset.ts`](../../packages/design/src/preset.ts)
(`@maocode/design`); a value this file names and the preset disagree on is a bug in one of them. Skills that apply
these rules: `unslop` (passes, signs of slop), `emil-design-eng` and `review-animations` (motion), `mobile-native`
(phone), `break-ui` (worst-case data), `learn-taste` (adding a rule here). Provenance:
[.agents/skills/adopt-from-reference/references/ui-skills.md](../../.agents/skills/adopt-from-reference/references/ui-skills.md).

## Direction

1. **Product.** A harness where a developer runs, steers, approves and reviews coding agents, thread by thread.
2. **Character.** Exact, calm, mechanical. The agent's work is loud; the chrome is quiet.
3. **World.** A layout at night: instrument readouts, a ledger of runs, keycaps.
4. **Moments.** The timeline's code, diffs and tool rows (what the agent actually did), and the approval card (the one
   place the user must act). These get the craft: monospace, line numbers, status in color. Nothing else does.
5. **Signature.** Keycaps. Every shortcut is shown as a small `Kbd` cap (⌘K, Enter, Esc), and run state is a single
   status dot that only moves while the run is live.

## Principles

1. **Quiet chrome, rich content.** Surfaces, borders and text come from one graphite ramp; color means something
   (accent = selection/focus/primary-next, green = done, amber = waiting on you, red = failed).
2. **One accent, used rarely.** Cobalt marks focus, the selected row, links, unread counts and switches. Primary
   buttons are the inverse fill (near-black on light, off-white on dark), not the accent.
3. **Hierarchy from size and color, not weight.** 400 and 500; 600 only for a view title.
4. **Sentence case.** No uppercase tracked labels, no trailing periods on labels and buttons, no exclamation marks.
5. **Every state exists.** Hover, focus-visible, active, disabled, loading, empty, error. Errors say how to recover.
6. **Keyboard first, phone always.** Every action reachable by keyboard with a visible ring; every target 44 px on a
   phone.
7. **No motion on keyboard actions.** The palette, picker and menus open instantly; only pointer-opened sheets and
   the drawer move.

## Type

Interface family Geist when installed, else the system UI face; Geist Mono / system mono for code, ids, counts.

| Token (`--mao-text-*`) | Size | Use                                              |
| ---------------------- | ---- | ------------------------------------------------ |
| `3xs`                  | 11   | tiny meta in dense rows (never body)             |
| `2xs`, `xs`            | 12   | meta, counts, kbd, badges                        |
| `sm`                   | 13   | secondary text, tool rows, settings descriptions |
| `md`                   | 14   | controls, sidebar rows, card titles              |
| `base`                 | 15   | chat prose, body                                 |
| `lg`                   | 18   | view titles in sheets                            |
| `xl`                   | 22   | empty-state and onboarding titles                |

Line heights `none 1`, `snug 1.35` (titles), `tight 1.5` (rows), `code 1.55`, `base 1.6` (prose). Tracking
`normal` everywhere under 16 px; `display -0.02em` only from 22 px. Numbers that change use `tabular-nums`.

## Spacing and density

A 4 px grid: tokens are 8 px steps with quarter steps (`0.5` = 4, `1` = 8, `1.5` = 12, `2` = 16, `2.5` = 20, `3` =
24, `4` = 32, `5` = 40, `6` = 48). Same thing, same size: one row height per list, one padding per card row.

| Density | Row | Padding | Where                                        |
| ------- | --- | ------- | -------------------------------------------- |
| Compact | 32  | 8 / 12  | sidebar rows, tool rows, menus               |
| Default | 36  | 12 / 16 | settings rows, palette rows, buttons         |
| Touch   | 44  | 12 / 16 | every control on a phone (`phone` condition) |

Groups: 2–8 inside a group, 12–24 between groups, 32–48 between sections. Sidebar 264 wide; timeline column 768 max.

## Color

Semantic tokens only (`--mao-color-*`). Light is the base; dark follows `prefers-color-scheme` until the user picks a
scheme (`data-scheme` on `<html>`), and a built-in theme (`data-theme`: `warm`, `contrast`) repaints the same tokens in
both schemes. The table is the default theme (graphite); the others are in "Themes".

| Token                                                 | Light                           | Dark                            | Use                             |
| ----------------------------------------------------- | ------------------------------- | ------------------------------- | ------------------------------- |
| `bg`                                                  | #fafafa                         | #141415                         | page                            |
| `bg-sidebar`                                          | #f4f4f5                         | #0f0f10                         | sidebar, deepest surface        |
| `bg-raised`                                           | #ffffff                         | #1c1c1e                         | cards, popovers, dialog         |
| `bg-muted`                                            | #efeff1                         | #232325                         | inputs, chips, user bubble      |
| `bg-code`                                             | #f4f4f5                         | #0f0f10                         | code and diff blocks            |
| `bg-hover` / `bg-active`                              | black 4 / 7 %                   | white 5 / 8 %                   | row hover / pressed or selected |
| `bg-inverse` / `fg-inverse`                           | #171717 / #fff                  | #ededed / #0f0f10               | primary button                  |
| `border` / `border-strong`                            | #e3e3e6 / #d4d4d8               | #28282b / #3a3a3e               | hairlines / control outlines    |
| `fg` / `fg-muted` / `fg-subtle`                       | #171717 / #48484f / #5f5f66     | #ededed / #a1a1a6 / #95959c     | three text roles                |
| `accent` (+`-fg`, `-subtle`, `-ink`)                  | #2f5bd8                         | #7c9cff                         | focus, selection, unread, links |
| `success` / `warning` / `danger` (+`-subtle`, `-ink`) | green 600 / amber 700 / red 700 | green 400 / amber 400 / red 400 | status                          |
| `focus`                                               | accent                          | accent                          | focus ring                      |

Every text role reaches 4.5:1 on every surface it sits on (`fg-subtle` on `bg-muted` is the floor, 5.5 light / 5.3
dark). Proof: `packages/design/test/preset.test.ts` checks every text role on its surfaces, the focus ring at 3:1 and
that this table matches the preset; `test/redesign.system.test.ts` reads every visible text element's computed color
against its painted background, in both schemes.

### Themes

| Theme      | Neutrals                                 | Accent            | For                                                     |
| ---------- | ---------------------------------------- | ----------------- | ------------------------------------------------------- |
| `default`  | graphite (the table above)               | cobalt            | everyone                                                |
| `warm`     | stone (light) / umber (dark), same steps | clay (terracotta) | long sessions on a warmer screen (dshfiles' paper look) |
| `contrast` | pure white / black, borders at full ink  | deep cobalt       | low vision, bright rooms: text reaches 7:1, not 4.5:1   |

Status colors stay the default's (inks deepened in `contrast`). Every theme passes the same contrast checks
(`packages/design/test/preset.test.ts` loops over every theme and scheme). The Foldkit Plus widgets repaint with every
theme too: `src/web/foldkit-theme.ts` holds one knob set per theme (its accent and surface are the tokens above,
converted to OKLCH), and the one sheet names each set under the same `data-theme` the preset reads, so a dialog, a tab
and a switch are the theme's accent beside the views. `test/theme-tokens.test.ts` checks each set against the tokens.

## Radius and elevation

Radii `xs 4` (kbd, badges), `sm 6` (small buttons, chips), `md 8` (buttons, inputs, rows), `lg 12` (cards,
popovers), `xl 16` (dialog, sheet, composer), `full` (pills only for the model chip and dots). Nested radius = outer −
padding, never below 4.

Elevation: `raised` (a hairline-level shadow on light, a top highlight on dark), `popover` (menus, picker),
`palette` (palette, dialog), `control` (buttons). On dark, depth is surface steps and hairlines.

## Motion

| Token                     | Value                           | Use                                     |
| ------------------------- | ------------------------------- | --------------------------------------- |
| `--mao-duration-fast`     | 120 ms                          | hover, press, toggles                   |
| `--mao-duration-base`     | 160 ms                          | popovers, tooltips, menu from a pointer |
| `--mao-duration-moderate` | 200 ms                          | tab indicator, chevrons                 |
| `--mao-duration-slow`     | 280 ms                          | drawer, sheets                          |
| `--mao-ease-out`          | cubic-bezier(0.23, 1, 0.32, 1)  | everything entering                     |
| `--mao-ease-in-out`       | cubic-bezier(0.77, 0, 0.175, 1) | on-screen movement                      |
| `--mao-ease-drawer`       | cubic-bezier(0.32, 0.72, 0, 1)  | drawer, sheets                          |
| `--mao-ease-hover`        | ease                            | color changes                           |

1. Transition named properties only (`background-color, color, border-color, transform, opacity`); never `all`,
   never width/height/top/left.
2. Press: `scale(0.98)` on `:active`, 120 ms ease-out. Enter: opacity + 4 px rise from `scale(0.98)`, never
   `scale(0)`. Exit faster than enter.
3. No animation on the palette, picker or anything opened by a key. Live state (a running tool, the streaming caret)
   may pulse opacity; nothing else loops.
4. Reduced motion: transforms drop, opacity fades stay (`base.css`).

## Iconography

One line set ([icons.ts](src/web/icons.ts)), 16 px, stroke 1.5, `currentColor` in the text role of its row (usually
`fg-subtle`). Icon box is the same width in every row; 8 px to the label. No emoji in the interface. A category that
needs color gets a status dot, not a colored icon.

## Components

The primitives live in [`src/web/ui/`](src/web/ui) and render on the gallery page (`/?gallery`). Each has these
states; a view that needs another variant adds it there, not inline.

| Component               | Variants                                                                                                                                                             | States                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Button                  | primary (inverse), secondary (raised + hairline), ghost, danger, icon; sizes xs 24 / sm 28 / md 36, 44 on a phone                                                    | hover, focus-visible ring, active scale, disabled 50 %, busy (label kept, `aria-busy`)   |
| Input, textarea, select | one height per size, `bg-raised` + `border-strong`, 16 px text on a phone (no zoom)                                                                                  | placeholder `fg-subtle`, focus ring, invalid (`danger` border + message below), disabled |
| Checkbox / switch       | checkbox: native control with accent-color; switch (settings): `role=switch` button, 32 × 18 track in `accent` when on, the label row is the 32 px (44 phone) target | checked, focus, disabled                                                                 |
| Menu / popover          | `bg-raised`, `popover` elevation, `lg` radius, rows 32 (44 phone)                                                                                                    | highlighted row `bg-active`, checked mark, disabled                                      |
| Dialog / sheet          | Foldkit Plus Dialog; sheet slides from the right on desktop, from the bottom on a phone                                                                              | open, leaving, focus trapped and returned                                                |
| Tabs                    | Foldkit Plus Tabs; underline indicator in `fg`, labels `fg-muted` → `fg`                                                                                             | hover, selected, focus                                                                   |
| Toast                   | bottom-right (bottom-center on a phone), `bg-inverse`                                                                                                                | enter/exit 200 ms, pause on hover                                                        |
| Badge / chip            | neutral, accent, success, warning, danger; 20 tall, `xs` text                                                                                                        | —                                                                                        |
| Kbd                     | mono `xs`, `bg-muted`, hairline, 4 radius                                                                                                                            | —                                                                                        |
| Card                    | `bg-raised`, hairline, `lg` radius, 16 padding (12 phone)                                                                                                            | tone stripe for approval/review (left border in status)                                  |
| List row                | 32 / 36 / 44 rows; icon box, label, meta right                                                                                                                       | hover, selected (`bg-active` + `fg`), focus ring inset, unread badge                     |
| Code block              | `bg-code`, hairline, `md` radius, mono 13, horizontal scroll, copy button                                                                                            | —                                                                                        |
| Diff                    | line numbers `fg-subtle`, `+` lines `success-subtle`, `-` lines `danger-subtle`, comment button per line                                                             | selected line                                                                            |
| Markdown                | prose 15/1.6, 65ch measure, headings 1.2em 600, inline code `bg-muted`                                                                                               | streaming caret                                                                          |
| Empty / loading / error | one title (`md` 500), one line, one action; loading is a skeleton row, not a spinner wall; error in `danger-subtle` with the recovery                                | —                                                                                        |
| Tooltip                 | native `title` for now; a styled one waits for Foldkit Plus Tooltip                                                                                                  | —                                                                                        |
| Readout                 | the context meter: a 14 px ring filled to the share, the figure in mono `2xs` beside it; no border, a surface only on hover or open                                  | low (accent), high (warning), full (danger)                                              |
| Model chip              | ghost control: chip icon + model name in `sm`, truncates at 240 px (160 on a phone); not a mono pill                                                                 | hover, open (`bg-active`)                                                                |

## Panels

1. **The tab names the panel.** On a wide screen a panel's header does not repeat its tab's title (the `h1` stays for
   screen readers); a phone shows one panel and no strip, so the title is drawn there.
2. **A panel header is a toolbar row**: the model chip and context readout lead, the panel's actions sit at the end,
   run state last; 44 px tall (52 on a phone), no hairline under it (the tab strip already separates).
3. **Every thread tab is the same view**: what differs between two tabs is their state, never their chrome.
4. **The sidebars are areas, not chrome.** A rail item is a panel of the dock (icon over a short label, 64 px rail,
   48 px items); the list beside it is the shown panel with a 44 px header (title, its menu, hide). Nothing is pinned to
   a sidebar: what the shell puts there by default (Threads, Usage, Traces) moves like any tab, and every drag has a
   menu path. The app's own controls (Settings, theme, Install, Board, connection) sit at the rail's foot.
5. **A slot owns its targets.** The shell's slot containers give plugin controls 32 px on a pointer and 44 px on touch or
   a phone, so a plugin's small status button is still a target.

## Phone

1. `phone` condition = ≤ 767 px. One layout area at a time: the switcher lists every panel (the sidebars' first); the
   app's controls are a menu drawer from the left on the drawer curve; scrim `scrim`.
2. 44 px for every control (`phoneTargets`), 16 px input text, safe-area padding on the composer and sheets.
3. Sheets are bottom sheets, full width; menus become full-width lists.
4. No horizontal page overflow: long ids, paths and code scroll inside their own block; a copyable command scrolls on
   its own line instead of breaking mid-JSON, and form fields take their own line on a phone.
5. Hover only where a pointer hovers: `_hover`, `_groupHover` and `_peerHover` are `@media (hover: hover)` in the
   preset, so a tapped row never keeps a tint (plans/17 WB6); write `_hover`, never a raw `:hover` selector
   (`test/styles.test.ts` fails on one). Press feedback is `:active` and works on touch; controls revealed on hover
   (a tab's close button, "Share as draft") are always shown under `touch` or `phone`.
6. Installed (PWA): theme color per scheme (`#f4f4f5` / `#0f0f10`, the top surfaces), keycap icon, standalone display.
7. A panel header wraps on a phone: the drawer button and the title on the first row, the panel's controls on the
   second. One row could not hold both, so the title truncated to a stub and the model chip collapsed to a sliver
   (`test/thread-header.system.test.ts` measures both).

## Adding a rule

Run `learn-taste` at the end of a session that corrected the UI; a rule lands here with its why, and a rule a check can
enforce lands as a check (`test/styles.test.ts`, `test/theme-tokens.test.ts`, `test/redesign.system.test.ts`).
