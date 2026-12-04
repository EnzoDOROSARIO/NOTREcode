# Visual editing: UI changes without reading code, and WebMCP always on

Owner round 15, item 9 (2026-12-04). The ask: kndwin's post "with weft and effect-ui I think you don't need to look at
the code anymore for all UI changes" ([x.com/kndwindev/status/2128677350519046278](https://x.com/kndwindev/status/2128677350519046278)),
"quite important; that was kinda the point of webmcp". Also: WebMCP pairing configurable as always-on (opt-out instead
of opt-in), with the banner optionally hidden.

Status: V1–V4 implemented (V1 `DECIDED` by the owner's ask); V5–V7 `CANDIDATE`.

## Findings

### What the demo shows

1. **The post** (read with `mao tweets context <url> --json` in a scratch home, tweet-context enabled; six stills at
   0.5–9.5 s of a 10.2 s video): text plus a link to `weft.kndwin.dev/?theme=posthog&mode=light`, no replies. The video
   is weft's docs page: one Login template, its source tree (`components/ui/recipes/*` tagged `recipe`, `web/*` and
   `terminal/*` tagged with the theme name or `override`), the file `login.ts` and a live preview. The theme switches
   posthog → ramp → mercury → anthropic and the platform Web → Terminal → iOS; the same template re-renders each time,
   and the tree highlights which files the theme or platform touched. Nobody edits code in the video.
2. **Weft** ([repo](https://github.com/kndwin/weft), [README](https://raw.githubusercontent.com/kndwin/weft/main/README.md),
   [llms.txt](https://weft.kndwin.dev/llms.txt), MIT): a shadcn-style, copy-in design system for `effect/ui`. A
   component's look is a `Recipe` of typed token values that knows no engine; a theme is Effect `Layer`s filling a token
   contract (12-step Radix scales), checked at build; engines render the same recipe as static CSS (web), OpenTUI
   (terminal) and `@effect/ui-native` (iOS/Android). `weft add` / `weft theme` copy components and themes in.
3. **Loom** (`@weft/loom`, served by `@weft/vite` at `/__weft/loom` in dev, [PR #8](https://github.com/kndwin/weft/pull/8)):
   a per-component playground from `*.loom.ts` — live props, scenarios replayed message by message on a timeline
   ("every message is a clip; scrub to any state, share the address"), and **sketches**: "throwaway screens built from
   your components, that reload as you or an agent save them". Every docs page is Markdown plus `llms-full.txt` for agents.
4. **So "no code" means**: the agent writes recipes, themes and sketches from typed, documented contracts; the human
   judges the rendered result (Loom, theme panel, live preview) and steers in words. It is not click-to-edit. The
   owner's "that was the point of webmcp" adds the missing half for maocode: the agent sees and drives the *running*
   app, and the human points at what to change.
5. **Effect UI devtools** (`@effect/ui-devtools`, installed from pkg.pr.new `4d6d7ec`; README in
   `node_modules/@effect/ui-devtools/README.md`): message log overlay, time travel, an MCP server and in-page WebMCP
   tools (`effect_ui_list_instances`, `get_state`, `diff_state`, `show_entry`, `dispatch`, `wait`, …). Instances have a
   name, component and path. There is **no DOM → instance or → source mapping** (no `elementFromPoint`, no data
   attribute in `@effect/ui/src` or `ui-devtools/src`). maocode mounts it dev-only with its own WebMCP off
   (`apps/web/src/web/effect-ui/devtools.ts:12`, `MAOCODE_EFFECT_UI_DEVTOOLS=1`, `apps/web/src/vite-config.ts:124`).

### What maocode already has

1. **Typed page commands and reads**: every agent-runnable action is a `page.*` command through `UiController`;
   `page.state`, `page.accessibilitySnapshot`, `page.visibleErrors`, `page.wait` (`plugins/webmcp/README.md:35-39`).
2. **Loom's equivalent**: sandbox scenes — nine plugins declare scenes, a viewer draws them, a runner writes one PNG
   per scene (`apps/web/sandbox/*`, `plugins/*/ui/scenes.ts`; roadmap row 20 in `plans/work/README.md`).
3. **Annotations** quote thread text as draft attachments of the next message (`plugins/annotations/README.md`),
   with page commands `page.annotations.*`; the target is a text passage only.
4. **Prior art for "point at UI"**: dshfiles `@dshfiles/annotations` (MIT, ours): crosshair pick, bounded capture
   (selector ≤4 levels, allowlisted attributes, ≤240 chars text, 16 computed styles, rect, origin+path; never values,
   `[data-private]` skipped), click guard (`src/ui/pick-session.ts:35`), and source resolution class/text →
   `file:line` through source maps (`README.md:68-79`). The web composer's "Point at UI" is still missing (VISION 78).
5. **Names in the DOM**: 103 `attr('data-part', …)` calls in `apps/web/src`, plus `data-kind`, `data-plugin`,
   `data-slot-item`; component names in `Html.component({ name })`; plugin islands by module id
   (`apps/web/src/web/plugin-islands.gen.ts`). Island hosts carry no plugin/module attribute.

### WebMCP pairing today

1. A person must click Pair WebMCP; "unattended pairing on real profiles" is `REJECTED` and a scratch-only opt-in
   `DEFERRED` (`plans/31-deferred.md:336-337`, `plugins/webmcp/README.md:64`). The owner's round-15 ask supersedes this
   for the **owner on loopback**.
2. The server already admits only the browser's authenticated human connection (`plugins/webmcp/src/pages.ts:164`);
   the click is enforced only in the page. A script holding the owner token could open a pairing for its own
   connection today; it cannot pair *another* connection's tab. Auto-pairing therefore does not widen server authority:
   it lets the owner's own tab answer `page.call` without the click. Decisions stay human (`webmcpLocal: false`,
   `consentDecisions`, README:16).
3. `CallerSessionShape` carries `owner` (`packages/kernel/src/invocation.ts:79`) but not whether the connection is
   loopback; the transport knows (`packages/transport/src/connections.ts:112-116`). The page-claimed origin is checked
   against loopback/served patterns (`plugins/webmcp/src/plugin.ts:93`); the browser's own `Origin` on the WebSocket
   upgrade is the web-auth plan's (PP7) concern.
4. Pairing starts in the shell on `WebMcpPairRequested` (`apps/web/src/web/shell/shell-update.ts:545`); the page agent
   runs only while `webmcpRequested` (`shell-subscriptions.ts:264`); the strip folds to a chip on `WebMcpHid`
   (`shell-update.ts:551`). An agent learns the pairing id only by a person copying it (README:52).

## Design: "Point at UI → change it"

The loop, end to end, on things that exist or one slice away:

1. **Pair** (V1, V2): the owner's loopback tab is paired on load; an agent finds it with `webmcp.pairings`.
2. **Point** (V4): the person presses Point at UI (composer ⋯, ⌘K, or an agent's `page.pick`), hovers, clicks. The
   capture is bounded (dshfiles' table) plus maocode's own names: nearest `data-part`, panel kind, island module and
   plugin, the component name chain, and `file:line` candidates (V3).
3. **Say** (V5): the capture becomes an annotation draft with an element target and a comment, sent with the next
   message: the agent gets "this element, in `plugins/x/ui/y.ts:120` (component `Foo`, part `header-lead`), make it…".
4. **Change**: the agent edits; dev HMR (or the plugin hot reload) repaints the tab.
5. **Check**: the agent re-reads through the same pairing (`page.accessibilitySnapshot`, `page.state`,
   `page.wait { renderRevision }`) and, for looks, a scene render (V6). The person judges in the page and points again.

What goes where:

1. **effect-ui (upstream asks)**: a dev-only DOM ↔ instance link (an attribute or a `WeakMap` the Inspector exposes:
   `instanceAt(element) → path of component names`) and the definition site of `Html.component` in dev. Until then
   maocode resolves names from its own markers (V3). File as an Effect-TS/ui issue only when the owner asks (rule n:111).
2. **Dev build**: a Vite dev-only transform writes a manifest of `data-part` names and `Html.component` names → `file:line`,
   and stamps island hosts with `data-island=<module id>`. Production builds carry none of it.
3. **Plugins**: picking and the element target are the annotations plugin's (it already owns drafts and quote parts);
   source resolution is an operation (`ui.source`) so CLI/MCP/agents get it; pairing stays the webmcp plugin's.
4. **Not a new kernel concept.** Everything is operations, page commands and a dev transform.

## Slices (ranked by user value)

Each slice: one revision, its own failing-first test, gates from the web-UX rules file. Disjoint file sets marked.

### V1 — WebMCP always-on for the owner on loopback, banner folded (S; implemented in this batch)

Files: `plugins/webmcp/src/{contracts,plugin,pages}.ts`, `plugins/webmcp/test/webmcp.test.ts`, `plugins/webmcp/README.md`,
`apps/web/src/web/shell/{shell-model,shell-update,shell-subscriptions}.ts`, a shell unit test, regen outputs.

1. `WebMcpOptions` gains `autoPair: boolean` (description says owner + loopback only) and `strip: 'shown' | 'folded'`
   (folded = the chip the strip's Hide already makes). `PageAccess` gains `autoPair` and `strip`; `webmcp.page`
   answers `autoPair: true` only when the setting is on, the origin matches a loopback default and the caller is the owner.
2. `webmcp.tab { _tag: 'Open', auto: true }` is refused unless the same three hold (server-side re-check).
3. Shell: once connected with the webmcp plugin loaded and no pairing requested, one `webmcp.page` read; `autoPair`
   → `WebMcpAutoPaired({ folded })` → same state as the click, `webmcpHidden: folded`. Revoke ends it for this page
   load (no immediate re-pair loop); a reload pairs again.
4. Failing first: `webmcp.test.ts` — auto Open refused for non-owner, non-loopback origin, setting off; accepted for
   owner on `http://127.0.0.1:*`. Shell unit test: auto message sets requested + hidden; revoked state does not re-request.
5. Proof: unit tests; screenshot desktop + phone of an auto-paired tab with the folded chip (scratch instance).

### V2 — `webmcp.pairings`: an agent finds the owner's tab (S)

Files: `plugins/webmcp/src/{contracts,pages,plugin}.ts`, `apps/cli/src/commands/page.ts`, tests.

1. Query `webmcp.pairings` (`@admin`, read-only): the caller principal's live pairings — id, origin, participant,
   opened-at, auto — never another principal's.
2. `page.tools` / `page.call` take `pairing` optional: exactly one live pairing of the same principal → that one; zero
   or several → `PageUnavailable` with the list command as the hint.
3. Failing first: two principals, each sees only its own; an omitted pairing with two tabs is refused naming both.

### V3 — Dev source manifest: element → component → `file:line` (M)

Files: `apps/web/src/vite-ui-source.ts` (new), `apps/web/src/vite-config.ts`, `apps/web/src/web/effect-ui/island.ts`,
`plugins/annotations/src/source.ts` (new op `ui.source`), tests.

1. Dev-only Vite transform over `apps/web/src/**` and `plugins/*/ui/**`: record `attr('data-part', '<name>')`,
   `Html.component({ name: '<Name>'` and `css.class` keys with their `file:line`; serve `/__mao/ui-sources.json`.
2. Island hosts get `data-island="<module id>"` (dev and prod: it names a plugin, no secret).
3. `ui.source { part?, component?, island?, text? }` (query): candidates from the manifest; text fallback searches the
   sources' exact visible text (dshfiles' rule: no match → no source, never a guess).
4. Failing first: the transform on a fixture file lists both names with lines; `ui.source` with a missing name answers
   empty; the prod build output has no manifest (bundle-budget test unchanged).

### V4 — Point at UI: the picker and `page.pick` (M)

Files: `plugins/annotations/ui/pick.ts` (new), `plugins/annotations/src/{contracts,ui-metadata}.ts`, composer ⋯ entry,
`page.annotations.pick` command, tests. Port `pick-session.ts`, the capture table and the click guard from
`@dshfiles/annotations` (MIT, ours; provenance header).

1. Pick mode: crosshair overlay above the layout, hover outline (one 2 px accent outline, 4 px radius), click
   captures, Esc leaves; on a phone, tap captures and a 44 px Cancel bar sits at the bottom. Keyboard: Tab walks
   `[data-part]` hosts, Enter picks.
2. Capture adds maocode names: nearest `data-part`, panel kind, `data-island` module and plugin, `ui.source` candidates.
3. Failing first: the capture of a fixture DOM never holds an input value or a `[data-webmcp-sensitive]` subtree;
   the picked click does not press the button underneath.

### V5 — Element annotations into the thread (S, after V4)

Files: `plugins/annotations/src/{store,drafts,contracts}.ts`, the agent-loop quote rendering, tests.

1. An annotation target is a passage or an element (capture + `file:line`); the quote part carries both to the model
   as Markdown ("UI: `header-lead` in `plugins/x/ui/y.ts:120` — comment").
2. Failing first: an element draft sent with a message reaches the model prompt with its source line and no DOM dump.

### V6 — Scenes as sketches for agents (M, later)

1. `scenes.list` / `scenes.render { scene, width }` operations over the existing sandbox viewer, so an agent renders a
   scene to PNG after an edit; a `sketches/` directory of throwaway scenes that reload on save (Loom's sketches).

### V7 — Effect UI devtools reads through the pairing (S, later)

1. In dev, register the devtools' read tools (`get_state`, `list_instances`, `diff_state`) as page reads under
   `webmcp.reads`, through `page.call` only — never their `dispatch` (page commands stay the only write path).

## Security notes (V1, V2)

1. Owner only, loopback only, setting on: all three re-checked on the server for `Open { auto }`, not trusted from the
   page. A LAN or federated origin always needs the click.
2. Auto-pairing adds no server authority (Finding "pairing" 2): page tools exclude decisions; operations keep the
   caller × page grant intersection.
3. The folded chip keeps saying the tab is paired; Revoke stays one press behind it.
4. Gap: the server trusts the page-claimed origin plus the authenticated connection; carrying `remote` (loopback) on
   `CallerSessionShape` would let `Open { auto }` check the socket itself. Recorded for PP7 (web auth).

## Open

1. `DECIDED` (lead, 2026-12-04): `webmcp.autoPair` is on by default, and only when the server binds loopback, the
   caller is the owner and the Origin check passes (a loopback origin); a non-loopback `server.host` turns it off on
   its own. Implemented on top of V1.
2. Upstream effect-ui DOM ↔ instance and definition-site link: not filed (owner, 2026-12-04); kept as a note in [web-load-and-fetch.md](web-load-and-fetch.md#upstream-notes-not-filed-owner-2026-12-04).
3. `DECIDED` (lead, 2026-12-04): the folded banner is one icon in the status bar (`folded` is the default for a tab
   that paired itself); its menu has Show the strip, Turn off auto-pair (`page.webmcp.autopair.off`) and Revoke.
4. Only `mao serve` mints the owner credential; a `vite dev` page (`apps/web/src/dev.ts`) is a plain token and never
   auto-pairs.

## Resume here

1. V1 landed (auto-pair, folded chip). V2–V4 implemented on 2026-12-05, one revision each:
   1. V2 `webmcp.pairings` (`@admin`): the caller principal's live pairings; `page.tools` / `page.call` take `pairing`
      optional and resolve the caller's only tab (none or several: refused with the ids and `mao webmcp pairings`).
   2. V3 `apps/web/src/vite-ui-source.ts` (`apply: 'serve'`): every `h.<tag>` builder gets `data-mao-source`
      (`path:line`, lines never move) and `data-mao-component` (the `Html.component` around it, else the component whose
      file imports the view file, learned from the dev import order). Effect UI has no public DOM ↔ instance hook:
      `Host.made(node, inst)` exists but is internal. `UiSource.of(element)` (`@maocode/webmcp/ui-source`) reads it.
      Not built: the JSON manifest, `data-island`, the `ui.source` operation (deferred, plans/31).
   3. V4 `page.pick` (`plugins/webmcp/src/pick.ts`, a page tool next to the page actions, not in the annotations plugin:
      it is a WebMCP tool and the page agent registers it). `page.call` waits up to two minutes for it. Proof:
      `apps/web/test/webmcp-pick.system.test.ts` (desktop + phone, the answer's file:line equals the clicked button's
      stamp and that line builds the element; the click does not press it), `plugins/webmcp/test/pick.test.ts`,
      screenshots `apps/web/artifacts/webmcp-pick-*.png`.
2. Next: V5 (deferred in plans/31), then V6, V7.
