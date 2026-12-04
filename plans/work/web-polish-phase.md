# Web polish phase (owner round 14, 2026-12-04)

Owner: "the web experience is much better than 2 days ago but still lacking on lots of basics; we need a real polish
phase". Written so any model can pick a slice and execute it without this conversation. Screenshots and the owner's words:
`thread-410c9f/.tmp/owner-ux-2026-12-02/r14-brief.md` and `r14-img1..9` (outside the repo, on the lead's Mac).

## How to run a slice (every executor)

1. One slice per jj workspace: `jj workspace add ../agent-web-ux-<slice> -r main@origin -m wip`, then
   `/Users/astahmer/.dsh/plugins/memory/projects/Users-astahmer-dev-maocode/setup.sh <workspace>`.
2. Read `AGENTS.md` (golden rules; Writing plugins 1-9), `apps/web/DESIGN.md`, and the helper rules
   `thread-410c9f/.tmp/owner-ux-2026-12-02/briefs/00-rules.md` (rule 15: broad test runs go to cachyos through
   `briefs/remote-test.sh`; only single files run on the owner's Mac).
3. Borrow first: DSH (`~/dev/dshfiles/plugins/@dshfiles/*`), then Linear, Notion, Raycast, VS Code, Vercel. Name what you
   took in the change description. Radii 4-6 px controls, 8 px popovers; quiet borders.
4. Each change: a test that fails before (scene `*.effect.test.ts` or browser `*.system.test.ts`), desktop 1280 + phone
   390 screenshots under `apps/web/artifacts/polish/<slice>/`, looked at. Gates from rule 6. Never raise lint/knip caps;
   bundle budgets only with measurements.
5. Finish with described revisions and an empty @; the lead lands (never push).

## Slices

| Id  | Slice | State | Depends |
| --- | ----- | ----- | ------- |
| PP1 | Drag from anywhere: panel header grip, launcher tiles, Settings nav rows | ○ | — |
| PP2 | Settings nav ⋯ does not move the row | ✓ `r14-a` (the menu drew inside the scrolling list; now a fixed layer; Escape closes the menu first) | — |
| PP3 | Settings controls from the schema, with plugin-provided controls | ○ | — |
| PP4 | Harnesses and Accounts sections as real panels | ○ | PP3 |
| PP5 | Activity panel, wide and narrow | ○ | — |
| PP6 | Copy pass: no config keys, op ids or backticks in UI text | ✓ `r14-a` (42 strings; `ui-copy-guard.test.ts`) | — |
| PP7 | Auth as plugins: maocode works with no sign-in (`web-auth`) | ○ | — |
| PP8 | Threads UI owned by the threads plugin, staged (a) list + new-thread page, (b) `thread-ui` | ○ | (b) after (a) |
| PP9 | Narrow-dock quality pass for every panel | ○ | PP5 |
| PP10 | Browser tests red on main | ○ | — |

### PP1 — drag from anywhere (r14-img1, img2, img3)

Today a panel moves only by its tab (`packages/docklayout/src/dom.ts` gestures, `page.layout.move`).
1. A panel header (`PanelParts.header` in `packages/web-plugin/src/panel.ts`, and docked panels' header row in
   `packages/docklayout/src/ui/view.ts`) gets a grip at its left, shown on hover/focus (6-dot glyph, 16 px, 44 px hit on
   touch). Dragging it starts the same gesture a tab drag starts (same drop zones, same copy-on-⌘ rule from R13 M5).
2. Launcher tiles (`plugins/launcher`, the "Choose a view" grid) are draggable: dropping one on a layout zone opens that
   view there (`page.layout.open` with `to`); click still opens it in place.
3. Settings nav rows (`apps/web/src/web/views/settings-sections-component.ts`) are draggable onto the rail / a dock: the
   drop opens a `settings-section` panel there (same as the row's "Keep in sidebar").
4. Keyboard path for each: the existing typed commands; no drag-only action.
Tests: one browser test per source (real mouse events), dropping into a sidebar and the centre.

### PP2 — Settings ⋯ jump (r14-img3)

Opening a nav row's ⋯ moves the row a few px. Find the cause (the ⋯ button mounting with a different line-height/margin,
or the row gaining a border when the menu opens). Fix: the button's box is always laid out (`visibility`), the open
state changes colour only. Test: the row's bounding box is identical before, while and after the menu opens.

### PP3 — settings controls from the schema (r14-img5)

Renderer: `apps/web/src/web/views/config-component.ts` (+ `settings-groups`), schemas from `config.schema`.
1. Map every schema shape to a control: boolean → switch; literal union → segmented (≤4) or select (>4) with each
   literal's annotation title/description (never an empty select: today `mode` renders an empty `▾`); number with
   min/max/unit → stepper with unit; duration → value + unit select; string array → token list (add on Enter, remove ×);
   record/struct → a titled group whose fields follow the same rules; secret reference → the secrets picker; path → the
   folder picker (project-picker-component).
2. Labels: a field's annotation `title`, else its key humanised (`maxTools` → "Max tools"); keys never shown raw except
   in the tooltip; the description from the annotation, Markdown rendered (no backticks shown as backticks).
3. A plugin can contribute a control for one setting key: a `SettingControl` UI contribution in
   `packages/runtime-contracts/src/ui.ts` (plugin, key, source island), used instead of the default.
4. Audit every settings section with the new renderer (screenshot each, list any still poor).
Tests: scene tests per shape; a browser test editing one of each.

### PP4 — Harnesses and Accounts sections (r14-img6, img7)

Both draw big cards with prose paragraphs and nix paths. Redesign as rows like DSH's AI accounts / settings rows:
1. Harnesses: one row per CLI: name, installed → latest version, owner (nix / npm…), a status dot; Update per row and
   Update all in the header; the long "Runs Nix's own profile upgrade…" text becomes a hover/details disclosure.
2. Accounts: the "N CLI logins found" adopt list becomes a compact list with one primary action; per-account problems
   (the Vibe `setup/status` failure) become a single status row with "How to fix" disclosure holding the command.
   Consider linking to the AI accounts panel instead of duplicating it (decide with the lead; record).
Tests: scene tests; screenshots side by side with DSH's AI accounts page.

### PP5 — Activity panel (r14-img8, img9)

1. Wide: one filter row (Since, Level, Kinds as compact dropdown/menus with counts, like Vercel's log filters / Linear's
   filter bar), a list of rows (time, kind badge, text, count) with grouping by day, row expands inline; empty state
   per filter; the "trace: unavailable — enable the plugin…" line becomes a quiet notice with an action button.
2. Narrow (sidebar): the filters collapse into one "Filter" button with a popover; rows show time + text, kind as a dot.
Tests: scene tests for both widths; dock-fit stays green.

### PP6 — copy pass

grep the UI text sources (`ui-metadata.ts` panel descriptions, empty states, Settings descriptions, notices) for
backticks, `.`-separated op ids, config keys and dev phrasing (r14-img1: "a view that opens this panel from a thread names
it with its `threadId` parameter"). Rewrite in the user's words; keep keys only in tooltips. A unit test scans panel
descriptions and empty-state strings for backticks / op-id patterns.

### PP7 — auth as plugins (r14-img4)

DECIDED (maocode lead, 2026-12-04): every auth surface (sign-in page, Settings sections for signed-in browsers, login
links, session TTLs, the sign-out timer, the session store) belongs to one `web-auth` plugin, on by default. Guards:
(a) web-auth may be off only while the server binds loopback: `mao serve` refuses a non-loopback bind (LAN, tailnet,
0.0.0.0) with web-auth off, naming one next step ("enable web-auth or bind 127.0.0.1"); (b) loopback without sign-in
still checks Host and Origin (DNS-rebinding guard). Steps: first a test pinning today's loopback no-token behaviour, then
inventory web-app's auth code (login links, sessions, `sessionMaxDays`, sign-out timer, signed-in browsers), then move it
into `plugins/web-auth` with both guards tested.

### PP8 — threads UI in the threads plugin

DECIDED (maocode lead): staged. (a) now: the thread list and the new-thread page become panel kinds of the threads
plugin (like the B1 moves in `web-ui-ownership-audit.md`). (b) after (a): a `thread-ui` plugin contributes the `thread`
panel kind (timeline + composer); the shell keeps only layout, dock, palette frame, dialog host and typed page commands;
the kind loads lazily and the entry chunk must shrink (measure before and after). (c) inside (b): a conformance test where
a scratch plugin overrides `thread` by id and the page draws it. Write (b)'s file-by-file plan before code.

### PP9 — narrow-dock quality pass

Extend `apps/web/test/dock-fit.system.test.ts` with visual checks beyond overflow (filters wrapping into more than two
rows, controls below 28 px, text columns under 20 ch), and fix each panel it flags, borrowing each panel's narrow layout
from a reference app.

### PP10 — browser tests red on main (found 2026-12-04 by R13-N)

Each fails on main@origin; reproduce on cachyos (`briefs/remote-test.sh`), find whether the test or the product is wrong,
fix the cause, keep the test's intent: `shell-docks.system` and `touch-dock.system` expect 3 rail items (main draws 4:
find the fourth and decide); `thread-header.system` on phone (title 194 px, wants ≥ 200); `dock-tab-reveal.system`'s
phone close step (focus after closing a tab).

