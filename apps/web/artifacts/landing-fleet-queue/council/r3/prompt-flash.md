# Visual council round 3 — Fleet landing queue panel

You are a visual design reviewer. Judge the attached screenshots and score the panel. Answer only; do not edit any file.

## The screen

A coding-agent harness (notrecode) has a web panel, **Fleet landing queue**. It reads the team lead's landing queue from two
plain files and shows what runs now, what waits its turn, and what the last attempts did. It is one panel inside an app
shell, not a whole page.

The screenshot set:

1. `landing-fleet-queue-1280.png` — desktop 1280×800, top of the panel.
2. `landing-fleet-queue-390.png` — phone 390×844, same state.
3. `landing-fleet-queue-refused-1280.png` — desktop, the same panel scrolled to its verdicts with one refusal opened.
4. `landing-fleet-queue-refused-390.png` — phone, same.
5. `reference-github-merge-queue-view.png` — GitHub's own merge queue view, kept as the density and layout reference.

`l-r124-*` are landing branches; `l-r124-alpha` and `l-r124-beta` are running on lanes 1 and 2, the 20 lines under
`Queued` are waiting, and `Recent` holds four settled verdicts (two pushed, two refused). A refused row's first failing
check is one line on the row and the whole failing test when the row is opened.

## Round 2 scores and the fixes round 3 made

Round 2: Opus 8/7/7/6 (panel 7), Flash mathias 8, Flash alex 8, Sol 7 → median 7.5. Opus said do not ship; its three
notes and the two Flash notes are what round 3 answers:

1. **Phone horizontal overflow (Opus, blocking).** At 390 the `Recent` card shifted left, `Refused ›` touched the right
   edge and the unwrapped `conflicts · VISION.md plugins/…` line forced the width, with about 50 px of blank under that
   row. Round 3 set `min-width: 0` and border-box on the row text cell and the check cell, truncates every chip with an
   ellipsis, moved the check line into the row head so its gap to the metadata line is 4 px, and the card no longer pans
   (a live probe measures `document.scrollWidth` 390 = `innerWidth` 390 and the list's `scrollWidth` = `clientWidth`).
2. **Verdict weight and glyph (Opus).** A refused row showed a clock, which reads as pending, and `Pushed` was grey while
   the other labels were dark. Round 3 gives refused a red x-circle, pushed a green check, and one label weight on every
   row: only the sha is muted mono.
3. **Metadata line (Opus, Sol).** No `·` between the timestamp and the lane on desktop, the phone wrapped the date and
   time onto two lines, and the first-red line sat about 16 px under the metadata. Round 3 puts one `·` between the
   timestamp chip and the lane chip, keeps the timestamp on one line (nowrap chip), wraps only between chips, and the
   first-red line is 4 px under the metadata. On a phone the lane chip now carries only `lane n` (the host name would
   have forced a third line); a desktop shows `lane n · host`.
4. Round 2 also had: header count 22 sits close to the title / to Refresh (both Flash seats), and the expanded refusal
   text is the same muted weight as the metadata (alex and mathias).

## What to answer

1. **A score from 1 to 10** for the panel as a product surface (median of the council is the bar; below 8 means it is
   not ready). One number, no range.
2. The three things that work best, briefly.
3. Up to three problems that still block an 8, ranked by impact. For each: where on the screen it is, what is wrong, and
   what a good version does instead. Be concrete about the pixels you can see (alignment, density, weight, truncation,
   wrapping, contrast, phone behaviour). Do not propose a rewrite or new features; this is polish.
4. If a fix from "Round 2 scores and the fixes round 3 made" does not hold up in these screenshots, say which one and why.
5. Anything that looks broken (overlap, clipped text, horizontal overflow, a control without an accessible name, a row
   that reads twice).

Judge the pixels, not the intent. If a detail is not visible, say "not visible" instead of guessing.
