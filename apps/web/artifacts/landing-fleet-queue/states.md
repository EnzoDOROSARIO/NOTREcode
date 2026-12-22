# Fleet landing queue panel: captures

The `integration-queue-fleet` panel (`plugins/integration-queue/src/ui/landing-fleet.ts`) drawn from one scratch
`notre serve --port 0` instance, with a fixture copy of the fleet's two files — never the live `land-queue.txt`/`ledger.tsv`.

| File                                     | Viewport | Pixels   | Scheme | Fixture                                                                      | Path to the panel                                            | `--expect`               |
| ---------------------------------------- | -------- | -------- | ------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------ |
| `landing-fleet-queue-1280.png`           | desktop  | 1280×800 | light  | `plugins/integration-queue/test/fixtures/fleet/*`                            | `/?view=integration-queue-fleet` (the panel's own URL state) | `l-r124-alpha`           |
| `landing-fleet-queue-390.png`            | phone    | 390×844  | light  | same                                                                         | same                                                         | same                     |
| `landing-fleet-queue-refused-1280.png`   | desktop  | 1280×800 | light  | same, scrolled to the verdicts, one refusal opened                           | same                                                         | same                     |
| `landing-fleet-queue-refused-390.png`    | phone    | 390×844  | light  | same                                                                         | same                                                         | same                     |
| `landing-fleet-queue-replaced-1280.png`  | desktop  | 1280×800 | light  | same, both refusals stamped now, plus `60 … l-r124-epsilon-2 queued by=lead` | same                                                         | `l-r124-delta`           |
| `landing-fleet-queue-replaced-390.png`   | phone    | 390×844  | light  | same                                                                         | same                                                         | same                     |
| `landing-fleet-queue-discarded-1280.png` | desktop  | 1280×800 | light  | the first fixture row, after `--click Discard` on `l-r124-delta`             | same                                                         | `Discarded l-r124-delta` |

| File                                     | sha256                                                             |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `landing-fleet-queue-1280.png`           | `df60bb248e6a948ee54d16e7706de675fba569944061ebc5ed0a2d4f16614d4c` |
| `landing-fleet-queue-390.png`            | `7f1f6d21accb81f5d57fe7f195736a0e5dbe2261c64212f9db6837acfe6d8b2c` |
| `landing-fleet-queue-refused-1280.png`   | `cab4aeb6f97c729435ea750d49ec85dc30024936fa0364df96ea4d8aeafb6e7d` |
| `landing-fleet-queue-refused-390.png`    | `d76ec1d73a1f1eb1265d48d0ea7355f5f7f148bcd453eff9cc23b1d0ed595e89` |
| `landing-fleet-queue-replaced-1280.png`  | `2d80e5cb06a9d37b2f167e0ce3cef8d7622980cc60d6bbb406516fd66b16a3c0` |
| `landing-fleet-queue-replaced-390.png`   | `435761c9e89bfc92ac94a73e3891811805e92d14c863f601a1fbca7a24e436ce` |
| `landing-fleet-queue-discarded-1280.png` | `6c39e8bbf05b275550200997e1e2802769acbcc0a43ea9c34c303e9753d7dd43` |

Instance: `node verification/src/scratch/main.ts up --evidence …`, then
`notre plugins enable integration-queue`, then
`notre config set integration-queue.fleet '{"queue":"…/land-queue.txt","ledger":"…/ledger.tsv"}'` (the fixture copy), then
`shot --at '/?view=integration-queue-fleet' --expect l-r124-alpha --viewport both`, then `down` by its recorded process
group. Scripted model, sealed home: no tokens, no live queue read. The `refused` pair adds
`--select '[data-fleet-check="l-r124-delta"]'`, the only way to reach the opened state from a URL: the toggle is the row's
own failing-check line.

What the fixture shows: 22 lines — `l-r124-alpha` on lane 1 (`m1-perso`) and `l-r124-beta` on lane 2
(`cachyos-x8664-alex`) running at the top, then 20 queued lines (`Queued #1`…`#20`); `landing.history` adds four settled
verdicts under `Recent`: two pushed (with their sha) and two refused. A refused row keeps its failing check on one line,
leading with the gate and the assertion; opening it swaps that same line for the full first red
(`file > suite > test`). The `refused` captures open `l-r124-delta`, which refused on `gate=tests`.

## Round 3: the phone width, measured rather than eyeballed

A probe against the same scratch instance at 390 px (Playwright, one page, `?view=integration-queue-fleet`), closed and
with `l-r124-delta` opened:

- `document.documentElement.scrollWidth` 390 = `innerWidth` 390, so the page never pans sideways.
- `ul[data-panel-list]` box 366 wide at x 12, `scrollWidth` 364 = `clientWidth` 364: nothing inside forces the card wider
  than its own lane.
- no element inside the panel has a right edge past 390 (the probe walks every element and reports its rect).
- head 340 wide at x 25, the verdict right edge 365 = the row's own inset, the check line 340 wide with its 24 px
  indent taken inside the box (`box-sizing: border-box`), 4 px between the metadata line and the first-red line.

The round-2 failure was the check cell's `max-width: 100%` plus a 24 px `padding-inline-start` in a content box: the cell
was 24 px wider than the row, the row 12 px wider than the list, and a click then scrolled that hidden 12 px — which is
why the `Recent` card looked shifted left and `Refused ›` touched the edge.

What the scene test pins down (no layout engine there): the failing-check line is a child of the row's head
(`data-fleet-head`), so its `100%` basis is the head's 340 px at 390 rather than the row's padding box, and the metadata
renders as one timestamp chip plus one lane chip with the `·` the lane owns. The pixel claim above is the browser probe.

## Reference

`reference-github-merge-queue-view.png` — GitHub's own merge queue view, from the GitHub Docs article
[Merging a pull request with a merge queue](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)
(image `/assets/images/help/pull_requests/merge-queue-view.png`). GitHub's screenshot, not ours; its copyright stays
GitHub's. It is kept for the council to compare layout and density side by side.

Not captured here: the dark cells and the 1280-wide hover/pressed state; the phone pair shows the same rows, so a dark
pass can come from the same fixture.

## A refusal a newer attempt replaced, and one a person discarded

Two rows left Needs attention on their own (2026-12-22), each on both widths:

- `replaced` — the fixture copy with both refusals stamped now (`sed` on rows 5 and 8, so the 24 h rule leaves them
  alone) plus one line the ledger alone holds,
  `60<TAB><now><TAB>l-r124-epsilon-2<TAB>queued<TAB>by=lead`. `l-r124-epsilon` counts up into `l-r124-epsilon-2` queued
  afterwards by the same owner, so its refusal is no work of anybody's: Needs attention holds one row, Next gains
  `#21 l-r124-epsilon-2`, and the refusal sits under Recent saying `replaced by 60` beside its check line — with Log and
  Requeue, and no Discard, because it already left. The pair is shot with `--select '[data-fleet-row="l-r124-epsilon"]'`
  only to scroll the row into the frame; the panel's own state is the same URL. The reason is the operation's answer
  (`landing.queue`, `landing.history`), so the count beside Needs attention is that same answer.
- `discarded` — the untouched fixture, `--click Discard` on `l-r124-delta`. The page's toast says
  `Discarded l-r124-delta: it is out of Needs attention.`, the panel's notice keeps the same words beside its `Undo`, and
  the row moves to Recent. One record is appended to the ledger copy, (`cancelled`, `discarded by=notrecode`); the
  refusal keeps its line.

Measured on the same instance at 390 px (Playwright, one page, `?view=integration-queue-fleet`), with the Discard button
of `l-r124-delta`: the button's box is 52.9 × 44 px, it takes focus, Enter runs it, its notice reads
`Discarded l-r124-delta: it is out of Needs attention.`, the notice's `Undo` is 44 × 44 px, and
`document.documentElement.scrollWidth` stays 390. The undo sits in the panel's notice at the top of the panel while the
page keeps one toast (message and Dismiss only, for every plugin), so a person who scrolled far down reaches it by
scrolling up or from the same row's `Requeue` under Recent.
