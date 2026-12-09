# Fleet landing queue panel: captures

The `integration-queue-fleet` panel (`plugins/integration-queue/src/ui/landing-fleet.ts`) drawn from one scratch
`mao serve --port 0` instance, with a fixture copy of the fleet's two files — never the live `land-queue.txt`/`ledger.tsv`.

| File                                   | Viewport | Pixels   | Scheme | Fixture                                            | Path to the panel                                            | `--expect`     |
| -------------------------------------- | -------- | -------- | ------ | -------------------------------------------------- | ------------------------------------------------------------ | -------------- |
| `landing-fleet-queue-1280.png`         | desktop  | 1280×800 | light  | `plugins/integration-queue/test/fixtures/fleet/*`  | `/?view=integration-queue-fleet` (the panel's own URL state) | `l-r124-alpha` |
| `landing-fleet-queue-390.png`          | phone    | 390×844  | light  | same                                               | same                                                         | same           |
| `landing-fleet-queue-refused-1280.png` | desktop  | 1280×800 | light  | same, scrolled to the verdicts, one refusal opened | same                                                         | same           |
| `landing-fleet-queue-refused-390.png`  | phone    | 390×844  | light  | same                                               | same                                                         | same           |

Instance: `node verification/src/scratch/main.ts up --evidence …`, then
`mao plugins enable integration-queue`, then
`mao config set integration-queue.fleet '{"queue":"…/land-queue.txt","ledger":"…/ledger.tsv"}'` (the fixture copy), then
`shot --at '/?view=integration-queue-fleet' --expect l-r124-alpha --viewport both`, then `down` by its recorded process
group. Scripted model, sealed home: no tokens, no live queue read. The `refused` pair adds
`--select '[data-fleet-check="l-r124-delta"]'`, the only way to reach the opened state from a URL: the toggle is the row's
own failing-check line.

What the fixture shows: 22 lines — `l-r124-alpha` on lane 1 (`m1-perso`) and `l-r124-beta` on lane 2
(`cachyos-x8664-alex`) running at the top, then 20 queued lines (`Queued #1`…`#20`); `landing.history` adds four settled
verdicts under `Recent`: two pushed (with their sha) and two refused. A refused row keeps its failing check on one line,
leading with the gate and the assertion; opening it swaps that same line for the full first red
(`file > suite > test`). The `refused` captures open `l-r124-delta`, which refused on `gate=tests`.

## Reference

`reference-github-merge-queue-view.png` — GitHub's own merge queue view, from the GitHub Docs article
[Merging a pull request with a merge queue](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)
(image `/assets/images/help/pull_requests/merge-queue-view.png`). GitHub's screenshot, not ours; its copyright stays
GitHub's. It is kept for the council to compare layout and density side by side.

Not captured here: the dark cells and the 1280-wide hover/pressed state; the phone pair shows the same rows, so a dark
pass can come from the same fixture.
