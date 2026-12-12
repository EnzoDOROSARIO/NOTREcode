# PoC: Inspect mode, "Why is this here?" (2026-12-05)

Round 20 owner brief, synthesis G1: none of the software explored has this. Alt+click any item of the web UI (or, with
inspect mode on, long-press it on a phone) and a small 8 px card says where it comes from and lets you act on it.
Borrowed from the browser devtools' element picker (pick, then a card), Figma's layer selection (outline every layer
while picking) and VS Code's "Inspect Editor Tokens and Scopes" (a small card naming the rule that set a thing).

Code: [plugins/inspect](../../plugins/inspect/README.md), a built-in **off by default** (`notre plugins enable inspect`).

## What it does

1. **Alt+click** any item of a page region (the shell already wraps each slot item in `data-ui-region` /
   `data-ui-item`): the click never reaches the control, and a card shows
   1. the region and item id (`shell.rail-foot › open-notifications`);
   2. the contributing plugin, its version and the generation's surface hash, on/off and the config layer that set
      `<plugin>.enabled` (default / installation / profile / project / thread);
   3. the contribution that put it in the slot (`ui.contributions ← inbox/ui-inbox`), with **explain**: the
      `operations.explain` plan of `ui.contributions`, windowed around this item's step;
   4. what code it loads (`island @notrecode/inbox/ui/bell`, `command page.webmcp.pair`);
   5. how `web.regions` arranges it, and from which layer;
   6. actions **Hide this item** (`inspect.hide` → `web.regions`), **Disable plugin** (`plugins.disable`, then an
      Undo toast that runs `plugins.enable`) and **Plugin settings** (page command `settings.section`).
2. **Inspect mode** (palette "Inspect UI" / "Stop inspecting UI", page command `page.inspect.mode { on }`, setting
   `inspect.outlines`): a thin dashed accent outline around every region item, solid on hover; on a touch screen a
   500 ms long press opens the card (the click after it is swallowed).
3. **One query for every channel**: `ui.provenance { regionId, itemId? }` (`notre ui provenance thread.composer.dock`,
   MCP, agent tool), plus `inspect.hide` and `inspect.mode`. The TUI and agents ask the same thing the card shows.

## Screenshots

The first version (the floating card the owner disliked, kept as "before"):

| Desktop 1280: the card                                                       | Desktop: every item outlined + card                                              | Phone 390: long press                                                            |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| ![](../../apps/web/artifacts/poc-2026-12-05/inspect/before-desktop-card.png) | ![](../../apps/web/artifacts/poc-2026-12-05/inspect/before-desktop-outlines.png) | ![](../../apps/web/artifacts/poc-2026-12-05/inspect/before-phone-long-press.png) |

The redesign (2026-12-05, after [inspect-ux-2026-12-05.md](inspect-ux-2026-12-05.md)): hover outline + infobar, docked
panel with breadcrumbs, slot tree and sections, bottom sheet on a phone:

| Desktop: hover outline + `plugin · slot` infobar                                | Desktop: the docked Inspect panel                                               |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ![](../../apps/web/artifacts/poc-2026-12-05/inspect/after-desktop-01-hover.png) | ![](../../apps/web/artifacts/poc-2026-12-05/inspect/after-desktop-02-panel.png) |

| Desktop: Hide with Undo                                                               | Phone 390: bottom sheet after a tap                                           |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ![](../../apps/web/artifacts/poc-2026-12-05/inspect/after-desktop-03-hidden-undo.png) | ![](../../apps/web/artifacts/poc-2026-12-05/inspect/after-phone-01-sheet.png) |

CLI recording: [apps/cli/artifacts/inspect-provenance.txt](../../apps/cli/artifacts/inspect-provenance.txt).

## Proof

1. `plugins/inspect/test/provenance.test.ts` (real local runtime, default built-ins): `ui.provenance` for
   `thread.composer.dock` returns `goals.row` from `goals@0.1.0`, its hash, `enabledBy: default`, produced by
   `ui.contributions ← goals/ui-goals (finalize)`, loading `island @notrecode/goals/ui/goal-row`; `inspect.hide` hides
   and shows it through `web.regions` (installation layer).
2. `apps/web/test/inspect.system.test.ts` (real dev server + Chromium): Alt+click the inbox bell → card names `inbox`,
   nothing opens; explain lists `inbox/ui-inbox`; Disable plugin → the bell disappears, Undo → it is back; palette
   "Inspect UI" → outlines; a phone page of the same installation opens the card with a long press.
3. Remote batch (builtins, runtime, w1, slot-catalog, plugin-islands, exposure groups, guest exposure, bundle budget,
   provenance): 9 files, 54 tests passed.

## What worked

1. Zero shell change: the region/item wrappers the shell already draws (`regions.ts`) are enough to pick, and one
   `shell.overlays` island holds the whole UI. Turning the plugin off removes every trace.
2. Everything the card shows was already known: `ui.contributions` entries carry `plugin`; the generation carries each
   plugin's version and surface hash; `kernel.explain` names the contribution and phase; `config.resolve` gives the layer.
3. Disable + Undo through the plugin manager's own operations: make-before-break reload, the island survives (its own
   plugin's version did not move), and the item comes back in place.
4. The mode as a setting: persisted, readable by any client, and a phone of the same installation follows it at once.

## What did not work / honest scope

1. **"The operation that produced the data"** is only the contribution that put the item in the slot
   (`ui.contributions ← goals/ui-goals`). What the island itself reads (`goals.watch`) is invisible: a `SlotItem`
   does not declare its reads. Fix proposal: an optional `reads: ReadonlyArray<OperationId>` on `SlotItem`, shown on the
   card with an `operations.explain` link each.
2. **The hash is the generation's surface fingerprint** (operations, contributions, versions), not a content hash of the
   code. Hot plugins have content hashes in `plugins.history`; built-ins have none.
3. **Shell items (`core:*`)** are not in `ui.contributions`; the card says "the shell draws this itself" and offers only
   Hide. The web shell's `coreRegionItems` would need to be served as data for the TUI/agents to see them.
4. **Undo is not exact**: Disable then Undo writes `plugins.builtin.<id>.enabled` twice, so the card then reads
   "on · installation" instead of "on · default". `config.unset` would restore the exact previous layer.
5. **Mode is installation-wide**: every open page lights up (the setting has no per-page scope).
6. **Hide has no Undo toast** (only Settings › Page regions or `notre inspect hide … --hidden false`).
7. **No guard** against disabling a plugin the page itself needs (web-app, threads): degraded is promised by golden
   rule 1, but the card could warn.
8. Outlines draw on each item's first-level boxes; an item that renders nothing or only `display: contents` children
   gets no outline, and regions carry no labels.
9. **No TUI surface** yet (the query is there; no picker in the TUI).
10. CLI oddity seen while recording: the first one-shot `notre ui provenance thread.composer.dock` listed 3 dock items,
    a later one 4 (`processes.rows` appears after a later generation). Not investigated.

## Every attempt tried and dropped

1. An Effect UI `<style>` element for the outlines: `h.style` does not exist in the Html vocabulary → the sheet is a
   `<style>` in `document.head`, added and removed by a subscription that runs only while the mode is on.
2. Inline `left` / `top` on the card with a phone rule using `!important` → CSS custom properties set inline and a
   phone rule that pins the card to the bottom edge.
3. The card always opening below the pointer → overflowed the window from the rail foot; it now opens upward from the
   lower half and caps at the window height with its own scroll.
4. The whole `operations.explain` plan (49 steps) in the card → pushed the actions off screen; windowed to the impl,
   `…`, and the item's step with one neighbour each side, numbered `31/49`.
5. Matching the plan step as `ui-<plugin>` → the kernel names it `<plugin>/ui-<plugin>`; caught by the unit test.
6. Inspect mode as in-memory state of the plugin (a `SubscriptionRef` + a subscription op) → dropped: a plugin is
   rebuilt on every generation (any disable/enable would reset it) and module-level state is a smell; the setting
   `inspect.outlines`, re-read on each generation, does the job with no new stream op.
7. Reading/writing config from the island through `@notrecode/config/contracts` → package cycle (config → runtime →
   inspect). `inspect.hide` writes `config.set` server-side by id; the island calls `plugins.disable/enable` and
   `operations.explain` by id.
8. `plugins.list` / `plugins.history` for version and hash → same cycle through plugin-manager, and history only knows
   hot plugin files; the kernel's generation info answers both.
9. Swallowing only the Alt `click` → the control's own `pointerdown` still opened a menu whose blocker covered the card;
   the Alt press is swallowed too.
10. The page's toast store for Undo → `toasts.show` takes a message only, no action; the inspector draws its own toast.
11. The backlog's Board as the browser test's target → not drawn in the default dev set; the inbox bell is.
12. A stand-in `goals` plugin in the unit test → replaced by the real local runtime with the default built-ins (plus the
    `config` built-in, without which `config.set` does not exist).
13. A `page.inspect` command that returns the card data to an agent → contributed page commands can only run an
    operation, open a panel or copy; the agent calls `ui.provenance` directly and `page.inspect.mode { on }` toggles
    the mode.

## Open questions

1. Add `reads` to `SlotItem` so the card names the data operations, not only the placing contribution?
2. Serve the shell's core items as data (`ui.contributions` entries of plugin `core`) so `ui.provenance` covers them?
3. Should Undo restore the exact previous layer (`config.unset`) rather than write `enabled: true`?
4. Per-page inspect mode (URL or local state) instead of an installation setting?
5. Promote from off-by-default to on-by-default once the Alt+click listener is shown harmless?

## Recommendation

**Iterate (keep).** The core claim holds with no shell change and three small operations: any item can say which
plugin, contribution and config layer put it there, and be hidden or switched off with Undo, on desktop and phone.
Next: `SlotItem.reads`, core items as data, exact Undo, a TUI picker.

## Decisions (2026-12-05, notrecode lead)

1. DECIDED: Disable plugin goes through the Plugins page: the card runs `page.plugins.disable { id }`, which opens
   Settings on Plugins and starts the manager's own switch path (`plugins.impact`, the impact dialog when other plugins
   need it, then the page's notice and Undo). The card's own `plugins.disable` call and toast are gone, so there is one
   Undo (`apps/web/test/inspect.system.test.ts`).
2. DECIDED: the plugin stays off by default.
3. Still open: `SlotItem.reads`, core items as data and a TUI picker.
4. REDESIGNED (owner: idea good, card bad): the floating card is replaced by the devtools pattern
   ([inspect-ux-2026-12-05.md](inspect-ux-2026-12-05.md)): hover outline + infobar, click pins into a docked panel
   (bottom sheet on a phone) with breadcrumbs, a keyboard slot tree and Plugin / Contribution / Data / Settings layer /
   Actions sections; Hide gets Undo; Escape closes the panel, then ends the mode. Dropped with it: dashed outlines on
   every item (noisy; only the hovered and the pinned item are outlined), the long press (in the mode a tap pins), the
   pointer-placed card. The tree is the page's DOM wrappers at pick time, not live: an item that leaves the page says so.
