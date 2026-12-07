# How should Discover size its cards, picture its list rows and draw a plugin with no screenshot?

Owner round 69 (2026-12-07), on the Discover page: the grid has one card size; the list shows a grey box with the
plugin's name instead of its picture; a plugin with no screenshot ("advisor", "Agent runtimes") is a big grey box with
its name.

## References

Captured at 1280 and 390 on 2026-12-07 (`apps/web/artifacts/r69-discover/raw/ref-*`, kept out of the repo; the sheets
carry them):

1. **Notion gallery view**: Layout › Card size, Small / Medium / Large, saved with the view, next to the layout choice;
   the size changes the column width, the cover keeps its ratio _(recall for the menu; the help page
   <https://www.notion.com/help/galleries> shows the gallery)_.
2. **Raycast `Grid`**: `itemSize` small / medium / large (later `columns`), one setting per grid
   (<https://developers.raycast.com/api-reference/user-interface/grid>).
3. **Finder / Photos**: one size control for the whole icon view, kept per window _(recall)_.
4. **Steam search** (<https://store.steampowered.com/search/?term=editor>): each list row leads with the item's capsule
   picture, about 120 × 45, name and meta beside it.
5. **Obsidian community plugins** (<https://obsidian.md/plugins?search=calendar>): every plugin without a picture is a
   square glyph tile on a colour of its own; List / Cards toggle beside the sort.
6. **VS Code Marketplace** (<https://marketplace.visualstudio.com/vscode>): a card with no banner is its icon centred on
   the card's own surface, never an empty frame.

Figma Community and the Chrome Web Store refused the headless capture (403, consent wall).

| Element               | Best at it        | maocode before              | Verdict                                                                 |
| --------------------- | ----------------- | --------------------------- | ----------------------------------------------------------------------- |
| Card size             | Notion, Raycast   | one size                    | copy: Small / Medium / Large select beside Grid/List, grid only         |
| Where the size lives  | Notion (per view) | —                           | adapt: the panel's own URL state (`p.discover.<panel>.size`, rule 7, 8) |
| List row picture      | Steam             | grey box with the name      | copy: the card's screenshot, 96 px (64 on a phone), same crop as cards  |
| No screenshot         | Obsidian, VS Code | grey 16:9 box with the name | copy: glyph on a square of the plugin's colour, centred on its tint     |
| Colour per plugin     | Obsidian          | —                           | adapt: the Agents directory's six identity tints, hashed from the id    |
| Glyph when none given | VS Code (generic) | the name                    | adapt: the first category's icon, else a package                        |

What none of them do that maocode needs: two Discover panels side by side keep their own size, and a link carries it.

## Built

1. `discover-component.ts`: `discoverUrl` (`PanelUrl`, field `size`), the Card size select, three grid column widths
   (200 / 300 / 440 px; small is two across a phone, large keeps the whole 16:9 picture on a phone), a small card hides
   its badge row (the switch says the state).
2. Rows read the same screenshots the grid reads (one `shots` cache, six reads at a time); a row's tile shows the image,
   an empty frame while it is read, the glyph tile when there is none or it failed.
3. `shell/children.ts`: the shell's own panel islands get `IslandInstance` (the panel id), so any `PanelUrl` state in
   them is that panel's. Before, Discover's size was written as `p.discover.size`, shared by every panel.
4. Not used: the artifacts plugin's server thumbnails (`artifacts.get include: thumbnail`) serve stored artifacts, not
   plugin manifest screenshots, and the plugin manager would need a dependency on artifacts for them; the list reuses the
   grid's `plugins.asset` reads instead.

## Captures

`apps/web/artifacts/r69-discover/sheet-{size,list,noimage}-{1280,390}.png`: main | after | reference.

## Visual council

Blinded pairs (ours against the reference, sides shuffled per pair): list 1280 (Steam), no-image 1280 (Obsidian), small
1280 (VS Code), large 1280 (Obsidian cards in round 2–3, Notion's help page in round 1), list 390, no-image 390. Seats:
GPT 6.2 Sol (`codex exec -s read-only`) and DeepSeek 4.1 Flash (`flash-seat.sh --image`, pixels). The Opus seat was not
run: `claude -p` could not be shown to avoid the account the brief excludes.

| Round | Changes before it                                                        | Flash (ours, median) | Sol (ours, median) |
| ----- | ------------------------------------------------------------------------ | -------------------- | ------------------ |
| 1     | first build                                                              | 6.75                 | (seat failed)      |
| 2     | rows 120 px (Steam), aligned switches, large cards less zoomed           | 7                    | 5.75               |
| 3     | small cards icon-led (VS Code tiles, no screenshot read), semibold names | 6.5                  | 6                  |

Our pairs' scores swing between rounds on unchanged pairs (Flash: no-image 1280 8.5 → 7 → 7, list 390 8 → 7 → 6), so
the median sits at 6–7 and has not reached 8. What both seats repeat:

1. Phone: the results start below the fold, under the search, the state segment, the layout row, the catalog note and
   the chips. That is the page's own chrome, not this change; Linear's Display menu (layout, size and grouping in one
   popover) would take one row away. Left for a follow-up.
2. A plugin with no screenshot as a compact card (Obsidian's icon beside the title) instead of a tinted 16:9 frame. Kept
   the frame at medium and large so a row of cards keeps one height; the small size is now exactly that compact tile.
3. Marketplace metadata (publisher, installs, rating) the catalog does not carry: skipped.
