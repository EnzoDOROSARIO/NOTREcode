# inspect

"Why is this here?" for any item of the web UI. Alt+click a button, a chip, a row of the composer's dock (or, with
inspect mode on, long-press it on a phone) and a small card says which plugin put it there, at which version and
surface hash, whether the plugin is on and which config layer decided it, the contribution of `ui.contributions` that
placed it (with the plan `operations.explain` shows), what code it loads and how `web.regions` arranges it. The card
can hide the item (`web.regions`), disable the plugin (with Undo) or open its settings.

Off by default (a proof of concept): `mao plugins enable inspect`.

| Desktop: the card on the inbox's bell                                    | Phone: long press in inspect mode                                            |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| ![](../../apps/web/artifacts/poc-2026-12-05/inspect/desktop-01-card.png) | ![](../../apps/web/artifacts/poc-2026-12-05/inspect/phone-01-long-press.png) |

## Every channel

1. `ui.provenance { regionId, itemId? }` — the query behind the card: `mao ui provenance thread.composer.dock`, MCP,
   an agent tool. The shell's own items (`core:*`) are not plugins and are not listed.
2. `inspect.hide { regionId, itemId, hidden }` — hides or shows one item through `web.regions` (installation layer).
3. `inspect.mode` and the page command `page.inspect.mode { on }` (palette: "Inspect UI" / "Stop inspecting UI") — the
   mode is the setting `inspect.outlines`, so every open page follows it.

Disable plugin runs the page command `page.plugins.disable`: Settings › Plugins opens and turns the plugin off the way its switch does (the impact dialog when other plugins need it, then the page's notice and Undo), so there is one way to turn a plugin off.

## Settings

`inspect.outlines` (per installation; `mao config set inspect.outlines true`): a thin outline around every region item,
and a long press opens the card on a touch screen. Alt+click works either way.

## How it plugs in

One island in `shell.overlays` listens for Alt+click (and the long press) on the whole page and reads the
`data-ui-region` / `data-ui-item` wrappers the shell already draws around every slot item, so no view knows about it.
Proof: `test/provenance.test.ts` (the goals plugin behind `thread.composer.dock`) and
`apps/web/test/inspect.system.test.ts` (disable from the card and Undo, palette mode, phone long press).
