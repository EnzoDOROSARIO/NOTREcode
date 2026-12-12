# Thread media timeline (2026-12-06)

The owner (round 43): "all of the screenshots shown in a thread should be easily visible and available anytime —
everything you or I sent, per turn; maybe a Google Photos-like timeline scrolling top to bottom (or reversed to follow
the chat), maybe with dividers per hour/day… think it properly, rephrase, debate with the council".

**Rephrased need.** In a conversation where a person and coding agents post many pictures over days (captures,
mockups, before/after pairs, HTML preview cards, files, and images an agent only names by path), the person wants every
one of them on one surface at any moment: who sent it, in which turn, when; full screen; back to the message. The same
across every conversation.

## References

| Product                                                 | What it does for this need                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Taken                                                                                                                                               | Skipped                                                                       |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Google Photos (web)                                     | Justified grid (each photo at its own aspect ratio, a uniform row height, a last row that is not stretched), sections per month and day, sticky day headers, a date scrubber on the right, a virtual grid that only mounts what is near the viewport; design goals "scrubbable, justified, 60 fps, instantaneous" ([Building the Google Photos Web UI](https://medium.com/google-design/google-photos-45b714dfbed1), [a reimplementation with its steps](https://dev.to/shaileshpandit/how-to-implement-google-photos-grid-in-javascript-575i)) | the justified grid, day sections with sticky headers, hour dividers inside a busy day, the date rail                                                | AI highlights, memories, map; drag-scrubbing with a floating date (follow-up) |
| Telegram / WhatsApp shared media                        | One chat's media behind its profile: Media, Files, Audio, Links tabs, an edge-to-edge square grid, newest first, tap to the viewer, "Show in chat" ([Telegram screenshots](https://telegram.org/tour/screenshots), captured into the visual council as the phone reference)                                                                                                                                                                                                                                                                     | the per-conversation scope, kind filters (Screenshots, Images, Pages, Files), Jump to message                                                       | square crops (screenshots lose their shape), newest-first as the default      |
| Slack files browser _(recall)_                          | Filter by person and channel; each file opens its message                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | sender and thread filters, the jump                                                                                                                 | the table layout                                                              |
| Apple Photos / Google Photos viewer _(recall)_          | A full-screen stage in the app's colour, ← and →, zoom, actions on a top bar, info                                                                                                                                                                                                                                                                                                                                                                                                                                                              | the stage in the page colour, facts and actions on a bar above, ← →, actual size, copy, download                                                    | the info side panel (the bar carries the facts)                               |
| Figma version thumbnails, Linear attachments _(recall)_ | A history of visual states with who and when; attachments listed per issue with their author                                                                                                                                                                                                                                                                                                                                                                                                                                                    | turn number and sender on each tile; the all-threads view as Linear's cross-issue list                                                              | —                                                                             |
| maocode today                                           | The in-thread gallery (`image-gallery-component.ts`, ← →, a strip, "Image 2 of 3"), the Deliverables panel (one thread's stored files as rows), `InlineRefs.imagesOf` (images a message names)                                                                                                                                                                                                                                                                                                                                                  | reused: the image reading (`artifacts.get`, `fs.readImage`), `InlineRefs.imagesOf` on the server, the dialog and its keys, `PanelUrl`, `PanelParts` | —                                                                             |

## Round 1 (neutral, our version not shown)

Prompt (verbatim):

```text
Answer from knowledge only; do not run commands or edit files. Max 300 words. Score your confidence /10.
In a chat between a person and an AI coding agent (also with other people), both sides post many screenshots and images over days (UI captures, mockups, before/after). The person wants to see every image of a conversation (or of all conversations) easily at any time: who sent it, which turn, when; open full screen; jump back to the message. They mention Google Photos' timeline as an inspiration. Q1: which products do a media timeline/gallery best (2-4), what to copy/skip; Q2: ordering and grouping (by day/hour/turn; newest first vs chat direction); Q3: where it lives (panel, tab, in-thread strip) and filters (sender, thread, kind, before/after pairs); Q4: phone; Q5: one idea we'd miss.
```

GPT 6.2 Sol (verbatim):

```text
OUGABOUGA

## SHOWCASE

1. ⚠ **Product references from memory**
   1. **Google Photos** — Copy day headers and fast date scrubbing. Skip curated highlights. The gallery should show every capture.
   2. **Telegram** — Copy the per-chat media grid. Skip the split between photos and images sent as files.
   3. **Discord** — Copy sender and channel filters and the jump from a result to its message. Skip typed search operators.
2. → **Group by local day, then by turn.** Default to newest first across turns. Offer oldest first to follow chat direction during a walkthrough. Preserve attachment order within each turn and show exact times on images.
3. → **Give Media its own conversation tab**, with **All Media** in the sidebar. In-thread thumbnails open the same full-screen viewer. Show sender, timestamp, and source turn, with a jump to the exact message. Filter by sender, thread, kind, and explicitly linked before/after pairs.
4. → **On phones, use a full-width grid** with sticky dates and a filter sheet. Tap to open, swipe between images, pinch to zoom. Keep **Jump to message** visible and restore the gallery position on return.
5. → **Add “Use in next message.”** Attach an old capture with its source link so “match this” gives the coding agent the exact image and lets it revisit the original discussion.

**Confidence 9/10**
```

DeepSeek 4.1 Flash (verbatim):

```text
OUGABOUGA. Answer from memory only.

**Q1. Best products**
1. Google Photos — scrub bar by date, sticky date headers, pinch-to-zoom-out density. Copy the ownership bias: one grid, users never think "which chat". Skip its confidence in AI grouping.
2. Slack file browser — per-channel filters, "from:@person" toggles, click-through to the message. Copy deep-link behaviour. Skip the table view; it is hostile to images.
3. iMessage/Photos "Details > Images" sheet — tiny surface, still gives every image of one thread. Copy its scoping to a single conversation.
4. Figma file grid as negative lesson: thumbnails with no context are useless at volume.

**Q2. Ordering**
Newest first by default, like Photos — people look for the recent thing. Group by day, collapse to hour inside dense days. Never sort by turn except as secondary tie-break. Offer "oldest first" toggle for before/after review. Show turn number as a badge, not a sort key.

**Q3. Where it lives**
Not a tab. A right-side gallery panel (toggleable), plus a per-message "see all images in this thread" affordance. Filters: sender (me/agent/humans), thread, kind (screenshot/mockup/diagram), and a "pairs" mode that stacks adjacent before/after shots side by side. Persist filters in the URL/state so a shared link reproduces the view.

**Q4. Phone**
Two-column grid, tap for full-screen swipe with pinch-zoom, swipe down to dismiss. Drop grouping chrome on narrow screens; keep a sticky month chip. Full-screen must have "jump to message" as a persistent button, not buried in a menu.

**Q5. Thing you'd miss**
Provenance asymmetry: the agent's images are mostly generated/mockups and people's are mostly real captures. A tiny "source" ribbon (capture vs rendered) is cheap and prevents a mockup being mistaken for evidence of the shipped UI.

Confidence: 7/10 (product judgement, no usage data).
```

## Round 2 (the lead's proposal against round 1)

Prompt (verbatim):

```text
Answer from knowledge only; do not run commands or edit files. Max 350 words. Score your confidence /10.
Round 2 of a design debate. Product: a chat between a person and AI coding agents (also other people); both sides post many screenshots, HTML preview cards, files, and agents also only reference image paths in markdown. Owner asks: "every screenshot in a thread visible and available anytime — everything you or I sent, per turn; maybe a Google Photos-like timeline, top to bottom or reversed to follow the chat, with dividers per hour/day".
Round 1 answers: Seat A — Google Photos day headers + date scrubber, Telegram per-chat media grid, Discord sender/channel filters + jump; group by day then turn; NEWEST FIRST default, oldest-first toggle; own conversation tab + All Media in sidebar; phone full-width grid, sticky dates, filter sheet, swipe/pinch, Jump visible; idea: "Use in next message". Seat B — Google Photos scrubber/sticky headers, Slack file browser filters + deep link, iMessage per-thread sheet; NEWEST FIRST, hour collapse in dense days, turn as badge not sort key; right-side toggleable panel not a tab; pairs mode stacking before/after; filters in URL; phone 2 columns, sticky month chip; idea: provenance ribbon (capture vs rendered mockup).
Lead's proposal: a Media panel per thread (opened from the thread header ⋯ and the command palette) plus an all-threads variant; justified grid grouped by day with sticky date headers, hour sub-dividers only inside busy days; NEWEST AT THE BOTTOM to follow the chat (setting to flip); each tile shows sender (person/agent), turn number, time; filters: sender, kind (image/screenshot/html card/file), thread; a message with two images shows them as a before/after pair; click opens full-screen viewer with left/right, zoom, Jump to message, copy/download; date scrubber at the side; images an agent only referenced by path count too; virtualised, lazy thumbnails, filters and open item in the URL.
Q1: Newest-bottom vs newest-top as default — pick one and argue against the other seat. Q2: Is a separate panel right, or should it be an in-thread strip / both? Q3: What in the lead's proposal is over-built for v1 and what is missing? Q4: How to label "turn" and sender on a 390 px tile without clutter? Q5: One concrete risk (privacy, perf, correctness) and its fix.
```

Claude Opus 5.5 (verbatim):

```text
OUGABOUGA

**SHOWCASE**

**Q1: newest at the bottom**
1. Pick: newest at the bottom, and the panel opens already scrolled to the bottom. Seats A and B want newest first because Google Photos does it, but Photos is a library. This panel sits next to a conversation.
2. Opening at the bottom gives their main benefit anyway: the newest item is the first thing you see.
3. Newest first breaks two things. Agent before/after screenshots read top to bottom in the order they happened. Jumping between the chat and the panel would also mean switching between two opposite directions.
4. Use the same direction in the all-threads variant. One setting flips both.

**Q2: panel or strip**
1. Make the panel the main view: a right-side panel on desktop (Seat B is right that it beats a tab) and a full-height sheet on a phone.
2. Skip a new in-thread strip, because messages already show their images inline. Instead, sync the two both ways: scrolling the chat highlights its tiles in the panel, and "Jump to message" flashes the message.

**Q3: what to cut, what to add**
1. Cut for v1:
   1. The justified grid. Use square tiles; HTML cards and file icons look bad when justified.
   2. The date scrubber. Most threads span a few days, so sticky headers are enough.
   3. Automatic before/after pairing. Guessing pairs goes wrong; let people opt in.
   4. The all-threads variant. Ship it after the per-thread panel is stable.
2. Add for v1:
   1. Remove duplicates when the same file is sent again.
   2. A "missing file" tile when an agent's referenced path no longer exists.
   3. Live updates while an agent is still writing.
   4. "Attach to composer", meaning use the image in the next message (Seat A's idea).
   5. An empty state.
   6. Keyboard navigation across tiles.
   7. Static thumbnails for HTML cards, not live iframes.

**Q4: tile labels at 390 px**
1. Keep the tile itself free of text. Show only a 14 px avatar dot in the sender's colour in one corner.
2. Put turn, sender and time in a small header row over each group of tiles: `#12 · Agent · 14:03`, sticky under the day header.
3. Show full details in the viewer, or on long-press.

**Q5: one risk and its fix**
1. Risk (privacy): image paths an agent only names in markdown. If the server opens whatever path is written, an agent or a pasted message can show `~/.ssh/id_ed25519.png`, or any file, to everyone else in the thread, including other people and remote viewers.
2. Fix:
   1. Resolve paths through one operation, only inside the thread's workspace roots and the attachment store.
   2. Check the real file type, not just the extension.
   3. Serve files through short-lived links scoped to the thread.
   4. Show anything refused as a "blocked path" tile that says why.

Confidence: 7/10. The strongest calls are Q1 and Q5. The cuts in Q3 depend on how long real threads run, which I haven't measured.

**FEEDBACK NEEDED**
1. Should agent-referenced paths outside the workspace show as blocked tiles or be hidden completely?
```

GPT 6.2 Sol (verbatim; the 16:30 run hit "You've hit your usage limit … try again at 5:49 PM", rerun at 17:51):

```text
OUGABOUGA

## SHOWCASE

1. → **Newest at the bottom.** Open at the latest media on first visit. That gives newest-first its main advantage in one click. Newest-first makes time run in opposite directions in the gallery and chat, which makes it harder to follow a debugging sequence across turns. Restore the last position on return and honor direct links.

2. → **Both, with one gallery.** Put a visible **Media** button in the thread header. Open a side panel on desktop and a full-screen view on phones. An inline **View 4 attachments** link opens the same gallery at that turn.

3. → **Make turns browsable in v1.** Keep day headers, sender and kind filters, and a viewer that jumps to the exact source message. The missing piece is a group for each turn that people can scan or link to. Defer the justified grid, hour dividers, scrubber, and all-threads view. Require an explicit before/after label from the sender before presenting two images as a comparison.

4. → **One turn label per group, one sender label per tile.** At 390 px, show **Turn 12** above the group and a short name like **Maya** or **Build agent** on each tile. Give the tile an accessible name with the full sender name and role. Put the timestamp and source details in the viewer.

5. ⚠ **A reused path can show the wrong screenshot.** If the agent overwrites `screenshot.png` in turn 13, turn 12 should still show its original image. Snapshot approved artifact references when the message arrives and serve the copy under thread permissions. If capture fails, show **Image unavailable** with a link to the source message.

**Confidence 9/10.**
```

DeepSeek 4.1 Flash and the substitute MiMo 2.6 Flash: failed — "Free usage limit reached" (opencode CLI). Recorded as a
failed seat, not as agreement.

Where Sol's round 2 moved the decisions: it agrees on newest at the bottom (opened at the latest); it would defer the
justified grid, hour dividers, scrubber and all-threads view (kept: the owner's brief asks for them, and the council's
visual rounds below judged them); it asks for an explicit before/after label (kept automatic but conservative, recorded
as an owner question); its risk — a path reused by a later turn shows the newer file in the older turn — is real for
images a message only names, and is a deferral below.

## Decisions (lead, after round 2)

| Question                                               | Round 1                                        | Round 2                                                | Decision                                                                                                                                                 | Why                                                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default order                                          | newest first (both)                            | newest at the bottom, opened at the bottom (Opus)      | **newest at the bottom**, a Newest first switch per panel (URL)                                                                                          | the view sits beside a chat and reads in its direction; a column drawn from the bottom up opens at the newest without a scroll script, so the "see the latest first" benefit stays |
| Where it lives                                         | a tab + All Media (Sol), a right panel (Flash) | the panel is primary, no new in-thread strip (Opus)    | **a panel kind** (opens beside the thread like any panel), the thread's ⋯ › Media…, the palette (Media… on the focused thread, Open all media), WebMCP   | maocode panels already dock right or in a tab; one surface, no strip (messages show their images inline already)                                                                   |
| Grid                                                   | —                                              | square tiles; justified is over-built (Opus)           | **justified** for pictures, fixed 4:3 tiles for pages and files                                                                                          | screenshots are wide and phone captures tall: a square crop hides the part that matters; the CSS flex technique (grow and basis by aspect ratio) costs no layout script            |
| Date scrubber                                          | Photos' scrubber (both)                        | cut for v1 (Opus)                                      | **a date rail** listing the days, click to jump; hidden on a phone                                                                                       | cheap as a list of day anchors; drag-scrubbing with a floating label stays a follow-up                                                                                             |
| Before/after pairs                                     | stack pairs (Flash)                            | automatic pairing guesses wrong, opt in (Opus)         | **automatic, conservative**: a message holding exactly two pictures, or pictures named `before`/`after` when both are there; the viewer shows both sides | the owner asked for "before/after shown together"; the rule is small and visible, a lone `after` is no pair                                                                        |
| Tile labels at 390 px                                  | turn as a badge (Flash)                        | no text on tiles, a group header row (Opus)            | `#turn · sender · time` on desktop tiles, `#turn` only on a phone; everything in the viewer's bar                                                        | sender and time matter most on desktop where the room is; a phone keeps one small badge                                                                                            |
| All-threads variant                                    | All Media (Sol)                                | after the per-thread panel is stable (Opus)            | **shipped** with a Thread filter                                                                                                                         | one operation serves both; the owner asked for "all threads"                                                                                                                       |
| Agent-named paths (privacy)                            | —                                              | resolve inside the workspace only, blocked tile (Opus) | `fs.readImage` in the thread's workspace (refuses outside it); an unreadable path is a tile that says why                                                | no new read path; the same guard the timeline uses                                                                                                                                 |
| Viewer rights and redaction                            | —                                              | —                                                      | `artifacts.media` reads through `messages.list` as the caller                                                                                            | guards that hide a thread hide its media; agent redaction applies                                                                                                                  |
| Use in next message, provenance ribbon (round-1 ideas) | Sol, Flash                                     | Opus: attach to composer                               | **deferred**                                                                                                                                             | worth it, but a composer contract change; recorded in plans/31                                                                                                                     |

## What shipped (slice 1)

1. `artifacts.media` — one read operation: per message, attachments, files a tool stored (an `artifacts.put` result)
   and images the text names (`InlineRefs.imagesOf`), newest first, with sender, turn (person messages up to it), time,
   kind (image, screenshot, card, file), before/after side, pixel size from the header, a read handle; filters by kind and
   sender; pages by cursor; every thread (the 200 most recently updated) or one.
2. The Media panel (`plugins/artifacts/src/ui/media.ts`): justified grid by day with sticky headers, hour dividers in a
   day with more than 24 items, the date rail, sender/kind/thread filters and the order in the URL per panel, a window of
   120 tiles with Show earlier, `content-visibility` on days, the viewer (← →, actual size, copy, download, Jump to
   message) with a pair side by side, a 15 s refresh.
3. `page.timeline.message.reveal` — scrolls a message of the focused thread into view and washes it; Jump to message is
   `thread.open` then this.

## Gaps left, with their reason

1. True virtualisation (mounting only the rows near the viewport, Photos' section estimates): the window of 120 and
   `content-visibility` hold for hundreds; thousands need it. Follow-up.
2. Thumbnails are the full images read as data URLs (as the timeline reads them): fine for screenshots, heavy for
   hundreds. A thumbnail size in `artifacts.get` is the fix.
3. Jump to message reaches a message the thread view has loaded; an older one needs `page.timeline.earlier` first.
4. Drag-scrubbing, pinch-to-zoom gestures beyond the browser's own, swipe between pictures on a phone.
5. An image a message only names by path is read from the workspace when shown: if a later turn overwrites the file,
   the older turn shows the newer picture (Sol, round 2). Snapshotting named images into the artifact store when the
   message is posted fixes it.
6. The visual council's round-5 asks: a compare slider for pairs, a badge on every tile, a phone bottom bar with the
   count between ← and →, a pinned day heading highlighted in the rail, swipe between pictures.
7. `artifacts.*` is not in the recorded `notre ops list` ids (an open owner question in `tooling/plugin-contracts`), so
   `artifacts.media` is not either.

## Visual council

Pairs: our phone grid against Telegram's shared-media screen ([captured from telegram.org](https://telegram.org/tour/screenshots),
shuffled a/b per round); our desktop grid (the real dev app, light, and the scene, dark), the viewer at 1280 and at 390
judged against Google and Apple Photos _(recall: no reference capture of either could be fetched)_. Seat: Claude Opus 5.5
through `claude -p` with read-only file access. GPT 6.2 Sol (usage limit until 17:49) and DeepSeek Flash (free quota)
could not sit rounds 1–3. Overall scores, our side:

| Round | Phone grid (ref.) | Desktop grid light | Desktop grid dark | Viewer 1280 | Viewer 390 | What the seat asked for                                                                                                                           | What changed                                                                                                                                                                                |
| ----- | ----------------- | ------------------ | ----------------- | ----------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 5 (8.5)           | 6.5                | 6                 | 5.5         | 5.5        | dark viewer, fit to screen, icon bar with ✕, arrows outside the picture; no slivers on a phone; captions off the tiles; one filter row on a phone | stage dark in either scheme, icon bar, arrows at the edge, 200 px rows, captions on hover and focus only, phone 3 square columns (a pair takes two), phone filters as menus                 |
| 2     | 6.2 (7.6)         | 5.6                | 6.2               | 6           | 6.4        | rows that fill the width, rail words matching headers, sort labelled, quieter Jump, one-line title                                                | rail says Today/Yesterday, Oldest first/Newest first, ghost Jump, one-line title                                                                                                            |
| 3     | 6 (8.5)           | 6                  | 6.5               | 6.5         | 6.5        | one grid system with full rows, n of N and a compare mode, title over a muted meta line, hidden disabled arrows, a clear order toggle             | justified rows (stretch capped at 1.6×), screenshots cropped from the top, title + "1 of N · #turn · sender · time" line, a pair is one stop, disabled arrows hidden, order as two segments |

| 4 | 6.4 (8.6) | 5.2 | 6.6 | 7 | 5.6 | thumbnail loading states, denser rows, near-black stage, quiet arrows, compare mode | the evidence run waits for every picture to decode (the light grid had been shot before), quiet arrows on the stage |
| 5 (Opus) | 6.4 (8.2) | 5.2 | 5.6 | 6.6 | 6.4 | one justified grid with 4–6 per row, a badge on every tile, compare mode, a lighter hour divider, counts that match the tiles | 170 px rows, lighter hour dividers, counts by tile, phone grid edge to edge |
| 5 (Sol) | 8 (7.5) | 6.5 | 7.5 | 8 | 6.5 | phone ← → beside the count in a bottom bar, full screenshots in tiles, details behind a button, a pinned day heading highlighted in the rail | not done in this slice (below) |

**Median of our side, round 5 (two seats, ten scores): 6.5 — below the bar of 8.** The gaps left are recorded with their
reason in "Gaps left" and in plans/31; the owner decides whether this slice lands before another visual round.

Round 5, Claude Opus 5.5 (verbatim):

```text
OUGABOUGA. Me look at six picture. Here scores.

## SHOWCASE

### A. Phone pair

1. **a-390** (Telegram shared media, recall): layout 8, density 9, type 8, states 7, polish 9 → **8.2**. Grid goes edge to edge with 1 px gaps. Kinds are a tab bar. Badge on tile (1:32).
2. **b-390** (candidate): layout 7, density 7, type 6, states 6, polish 6 → **6.4**.
   1. Hour dividers ("13:00") look same as day header ("Today 26"). Hard to scan.
   2. Tiles have no kind or sender badge. Screenshot crops all look alike.
   3. "All kinds" dropdown hides kinds. One tap more than tabs.
   4. Gutter is 12 px on side, 2 px between tiles. Look half-built.
3. Ship **b**, because it does the job (filters, day groups). It should copy from a: edge-to-edge grid, a kind tab or segment row instead of the dropdown, small badges on tiles.

### B. Desktop and viewer alone

| | layout | density | type | states | polish | overall |
|---|---|---|---|---|---|---|
| c-1280 | 5 | 3 | 7 | 5 | 6 | **5.2** |
| d-1280 | 6 | 4 | 7 | 5 | 6 | **5.6** |
| e-1280 | 7 | 6 | 7 | 6 | 7 | **6.6** |
| f-390 | 7 | 7 | 6 | 6 | 6 | **6.4** |

1. c: before/after pair takes the whole row, but the single tile only takes half a row. Size jumps around. Header says "3", only 2 tiles show (pair counts 2). The "#1 · You · 17:47" chip shows on one tile only.
2. d: date rail on the right is good, like Google Photos scrubber (recall). But only 2 tiles per row at about 1100 px; Google Photos shows 5–6 (recall). Bottom tiles render blank, with no placeholder.
3. e: meta line and actions (Jump to message, copy, download) are good. About 230 px dead space top and bottom. Next chevron is tiny and sits on the edge. Backdrop is warm brown; Apple Photos and Google Photos use near-black (recall).
4. f: stacking before over after is right. Title and meta cut off. Next chevron about 16 px, at bottom, not a 44 px target. No swipe hint.

### C. Top 5 fixes, ranked

1. One justified grid. Tile height same per row: 4–6 per row on desktop, 3 on phone. Before/after pair spans 2 cells, never the full row.
2. Same overlay on every tile: kind icon (pair, page, file) plus a sender dot or avatar. Desktop shows meta chip on hover only. Blank tiles get a skeleton or a file-type card.
3. Viewer: prev and next with 44 px targets on both sides, arrow keys, swipe on phone. Pair gets a compare mode: slider or before/after toggle (Apple Photos edit compare, recall).
4. Viewer fills the space: picture gets max height, neutral near-black backdrop. Phone title is filename only on two lines, meta under it.
5. Make "Today 26" a sticky day header. Make hour dividers smaller and lighter, or drop them under ~10 items. Fix the count so it matches the tiles shown (or label it "items").
```

Round 5, GPT 6.2 Sol (verbatim; images attached to `codex exec -i`):

```text
OUGABOUGA

## SHOWCASE

| Screen | Layout | Density | Type | States | Polish | Overall |
|---|---:|---:|---:|---:|---:|---:|
| A · phone reference | 6 | 6 | 9 | 8 | 9 | 7.5 |
| B · phone candidate | 8 | 9 | 7 | 7 | 7 | 8 |
| C · light desktop grid | 6 | 5 | 8 | 7 | 7 | 6.5 |
| D · dark desktop grid | 8 | 7 | 8 | 8 | 7 | 7.5 |
| E · desktop viewer | 9 | 8 | 7 | 8 | 8 | 8 |
| F · phone viewer | 7 | 7 | 6 | 6 | 7 | 6.5 |

Scores are out of 10. States reflect visible selections and controls. Interaction, loading, and error states are unverified. I treated B’s “Back to scenes” as harness chrome.

**Phone verdict. Ship B for coding chat.** It puts sender, kind, and sort above a grid that starts 22% down the screen. A’s grid starts 58% down. A should copy B’s gallery-first placement. B should borrow A’s clear active-state underline and compact video badge as a model for identifying artifact types.

**Desktop grids.** Google Photos web’s compact day groups set the density benchmark (recall). C’s cropped previews and half-empty second row make three artifacts feel scattered. D’s day headings, date rail, and joined Before/After tile make the collection easier to scan.

**Viewers.** Apple Photos’ image-first viewer sets the benchmark for restrained controls (recall). E gives both images equal space and makes “Jump to message” easy to find. F fits both images at once. Its filename and source line truncate, and the lone next arrow sits far from the item count.

### Five fixes, ranked

1. Put phone Previous and Next controls beside the item count in a bottom bar with 44 px targets.
2. Fit full screenshots inside tiles, keep phone rows a consistent height, and cap isolated tile widths on desktop.
3. Keep “Before and after” in the phone header. Put full filenames and message details behind a details button.
4. Give pages and files a recognizable icon and filename so users can identify them before opening.
5. Keep the current day heading visible while scrolling and highlight its entry in the desktop date rail.
```
