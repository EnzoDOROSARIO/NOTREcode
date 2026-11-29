> Status (2026-11-29): **In progress**. The rest of phase 3b and phase 4 of [30-effect-ui.md](../30-effect-ui.md):
> every Foldkit view left moves to Effect UI, the shell root becomes an Effect UI root, Foldkit leaves the page, the
> budgets go down and a plugin reload keeps every panel drawn. Progress and "Resume here" at the bottom.

# Plan: the rest of phase 3b and phase 4 (shell on Effect UI, Foldkit removed)

Lead: agent-eui-3b, taking over from the eui-3b thread. Base `main@origin` `68511626` (the timeline move).

## 1. Where it stands (measured 2026-11-29)

`rg -l "from '(foldkit|@foldkit|foldkit-)" apps/web/src packages/docklayout/src | xargs wc -l` → 13 264 lines in 64
files. The biggest: `main.ts` 1 891, docklayout `view.ts` 1 287, `views/thread-view.ts` 893, docklayout `update.ts`
523, `sources.ts` 421, `replay/page.ts` 414, the thread header bodies (review card 392, branches 371, context 353, wake
menu 232, goal chip 194, run control 192), `draft-body.ts` 333, `thread-panel.ts` 306, `gallery.ts` 284, settings
sections 273, `ui/parts.ts` 272, picker 258, palette wrapper 248, `pair.ts` 226, `entry.ts` 203.

Plugin bodies still on the v1 `api.hosted` API on main: inbox push, leftovers, webmcp settings (an executor moves
them, one commit per plugin); portals and runtime secrets moved and are landing.

## 2. Decisions (lead; the owner delegated them)

| Decision                                                                                                                                                                                                                                                                                                                         | Tag                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Deprecation window for v1 plugin modules: after Foldkit leaves the shell, a `Module` that only answers `api.hosted` keeps rendering through a v1 compatibility host loaded lazily, only for such a module; the entry carries no Foldkit                                                                                          | `DECIDED` (2026-11-29) |
| The v1 host keeps `foldkit` (core only: `foldkit`, `foldkit/html`, `foldkit/message`, `foldkit/submodel`) as a lazy-only dependency and runs each v1 body as its own small Foldkit program in its element; `foldkit-bundle`, `foldkit-surface`, `foldkit-mixins(-ui)` and `@foldkit/ui` are removed. Reimplementing `h.submodel`, `Command` and `Mount` costs more than one lazy chunk nobody loads | `DECIDED` (2026-11-29) |
| The plugin manager marks a plugin whose UI module is v1 with "uses the v1 UI API" and a link to `docs/guide/plugin-author.md` §4                                                                                                                                                                                                 | `DECIDED` (2026-11-29) |
| Removing the v1 host is a `DEFERRED` row in [31-deferred.md](../31-deferred.md), due with the second `cli-v*` release after phase 4 ships                                                                                                                                                                                        | `DECIDED` (2026-11-29) |
| Every first-party module moves to v2 before the cutover; none keeps an `api.hosted` fallback once the page no longer offers Foldkit in `api` for v2 modules                                                                                                                                                                      | `DECIDED` (2026-11-29) |
| Make-before-break reload returns with the root: a reloaded plugin's body is built and its first draw validated off-screen, then swapped in; a body that fails keeps the old one drawn                                                                                                                                             | `DECIDED` (owner)      |

## 3. Order (strangler: every chunk leaves main green)

Leaves first, so each lands on its own with the island recipe; the root and the dock move last, in one cutover,
because docklayout's `Body` is a Foldkit shape that both the shell and every builtin body speak.

1. **3b.4 thread header bodies** — goal chip, wake menu, branches, context meter and plan mode, run control, review
   card, as Effect UI components that read through operations themselves. Each takes the tab's facts (thread, run,
   pending call) from one per-panel channel (`views/thread-facts.ts`, like `composer-facts.ts`); the cross-talk the
   panel did through `onOut` (a started turn resets the run control) becomes a fact change. Hosted as islands in
   `thread-panel.ts` until 4.D. One commit per body. Hot file: `thread-panel.ts` (serialize).
2. **3b.5 picker and palette wrapper** — `views/picker.ts` and the Foldkit half of `views/palette.ts` become Effect UI;
   the shell keeps open/closed and the seed (as the palette body already does). Hot file: `main.ts` (serialize).
3. **4.A settings chrome** — `settings-sections(-body)`, `profiles(-body)`, `theme`, `draft-body` as Effect UI.
   `draft-body.ts` keeps its Yjs editor mount (an Effect UI `Mount`). Disjoint from 3b.4; parallel.
4. **4.B standalone pages** — `gallery.ts`, `pair.ts`, `replay/page.ts` each mount their own Effect UI root
   (`BrowserHost.mountEffect`), not through the shell. Disjoint; parallel.
5. **4.C thread panel** — `thread-view.ts` + `thread-panel.ts` become one Effect UI thread panel component per tab that
   owns the thread's state; the page commands (`page.composer.type/send`, readback) reach it through the
   `ui-control` registry rather than the shell's Model. The facts channels of 3b and 3b.4 collapse into its props.
6. **4.D + 4.E cutover (one change, reviewed by file group)** — docklayout's view/update/panels/model/body/hosted/
   sources/registry render through Effect UI (`Body` becomes `{ component, events }`); `main.ts` becomes the shell root
   component, `entry.ts` mounts it; every island host (`effect-ui/island.ts`, `island-host*`, `shell-channel.ts`,
   `panel-channel.ts`, `views/*-body.ts` wrappers, `lazy-bundle.ts`, `foldkit-theme.ts`, `ui/button.ts`, `ui/parts.ts`
   Foldkit half, `icons.ts` Foldkit half) is deleted; the v1 host lands as `packages/docklayout/src/v1-host.ts` behind a
   dynamic import; `foldkit-bundle`, `foldkit-surface`, `foldkit-mixins(-ui)`, `@foldkit/*` leave `package.json`,
   `pnpm-workspace.yaml` and `vite-config.ts`; make-before-break reload in the new registry; budgets lowered.

## 4. Gates for every chunk

`node --run typecheck`, `node --run lint` (knip caps: a staged file nothing imports trips `apps/web files`; never land
an unreferenced module), `node --run fmt:check`, `node --run regen -- --check`, `node --run features:check`, the
touched tests, `apps/web/test/bundle-budget.test.ts`, `tooling/agents-md/test/agents-md.test.ts` (dead links after a
rename). Golden rule 12 for any chunk touching the shell: `apps/web/test/ui-control-{commands,controller,snapshot}.test.ts`,
`plugins/webmcp/test/{webmcp,reads}.test.ts`, and on Linux `pnpm run test:remote -- system page-actions page-reads
webmcp-commands`. Phone 390 px, 44 px targets, YumCSS tokens only; keep every DOM id a system test reads.

## 5. Tests that must fail first

1. v1 window: `apps/web/test/plugin-module-v1.effect.test.ts` — a module that only answers `api.hosted` renders its
   body after the cutover, and the entry chunk has no `foldkit` module (red: today's v2-only page without the v1 host).
2. Plugin manager: the v1 module's plugin shows "uses the v1 UI API" with the guide link (red before the marker).
3. Make-before-break: `packages/docklayout/test/reload.test.ts` — reload a plugin whose next body suspends its first
   draw; the panel keeps the old body's text until the next one is ready, and a next body that fails keeps the old one
   (red on today's blanking registry).
4. Budgets: `bundle-budget.test.ts` asserts no `foldkit` module in any chunk but the v1 host's, and the entry budget
   is the measured size + ~2 %, numbers in the comment.

## 6. Progress

| Chunk | What                                                       | State                       | Evidence                                                             |
| ----- | ---------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------- |
| 3b.3  | Timeline on Effect UI                                      | landed 2026-11-29 `68511626` | `timeline.effect`, `markdown-view.effect`, `timeline.system`         |
| 2b    | Portals chip and runtime secrets on v2                     | landing                     | `secrets-ui-v2`, `portals/test/ui`                                   |
| 2b    | Inbox push, leftovers, webmcp settings on v2               | executor                    | —                                                                    |
| 3b.4  | Thread header bodies                                       | next                        | —                                                                    |
| 3b.5  | Picker, palette wrapper                                    | —                           | —                                                                    |
| 4.A   | Settings chrome, draft body                                | —                           | —                                                                    |
| 4.B   | Gallery, pair, replay pages                                | —                           | —                                                                    |
| 4.C   | Thread panel                                               | —                           | —                                                                    |
| 4.D/E | Dock + shell root cutover, v1 host, reload, budgets lowered | —                           | —                                                                    |

Resume here: 3b.4 (thread header bodies), with 4.A and 4.B in parallel workspaces.
