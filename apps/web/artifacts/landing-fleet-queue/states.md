# Fleet landing queue panel: captures

The `integration-queue-fleet` panel (`plugins/integration-queue/src/ui/landing-fleet.ts`) drawn from one scratch
`notre serve --port 0` instance, with a fixture copy of the fleet's two files — never the live `land-queue.txt`/`ledger.tsv`.

| File                                   | Viewport | Pixels   | Scheme | Fixture                                            | Path to the panel                                            | `--expect`     |
| -------------------------------------- | -------- | -------- | ------ | -------------------------------------------------- | ------------------------------------------------------------ | -------------- |
| `landing-fleet-queue-1280.png`         | desktop  | 1280×800 | light  | `plugins/integration-queue/test/fixtures/fleet/*`  | `/?view=integration-queue-fleet` (the panel's own URL state) | `l-r124-alpha` |
| `landing-fleet-queue-390.png`          | phone    | 390×844  | light  | same                                               | same                                                         | same           |
| `landing-fleet-queue-refused-1280.png` | desktop  | 1280×800 | light  | same, scrolled to the verdicts, one refusal opened | same                                                         | same           |
| `landing-fleet-queue-refused-390.png`  | phone    | 390×844  | light  | same                                               | same                                                         | same           |

| File                                   | sha256                                                             |
| -------------------------------------- | ------------------------------------------------------------------ |
| `landing-fleet-queue-1280.png`         | `60fd0aa9fc661235bf25cb90c5a4bb8e97d6c3957575ef25ce5af196180555e9` |
| `landing-fleet-queue-390.png`          | `8c1f6dfa2ace1c775ec2f9aa9adfa3bc7fdb6995a7d624876499e1ef3afba71c` |
| `landing-fleet-queue-refused-1280.png` | `ef521ba4d17b4259e6d420d4cb8d40c6573ca19887768d30f83234ff855cb4ac` |
| `landing-fleet-queue-refused-390.png`  | `47dd77ec9bcfd4c4e8f09570b377cb1e3e5268230796f4dd66fae029ff8936ee` |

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
