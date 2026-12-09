# Fleet landing queue panel: captures

The `integration-queue-fleet` panel (`plugins/integration-queue/src/ui/landing-fleet.ts`) drawn from one scratch
`mao serve --port 0` instance, with a fixture copy of the fleet's two files — never the live `land-queue.txt`/`ledger.tsv`.

| File                           | Viewport | Pixels   | Scheme | Fixture                                                             | Path to the panel                                            | `--expect`     |
| ------------------------------ | -------- | -------- | ------ | ------------------------------------------------------------------- | ------------------------------------------------------------ | -------------- |
| `landing-fleet-queue-1280.png` | desktop  | 1280×800 | light  | `plugins/integration-queue/test/fixtures/fleet/*`, copied to a temp | `/?view=integration-queue-fleet` (the panel's own URL state) | `l-r120-gamma` |
| `landing-fleet-queue-390.png`  | phone    | 390×844  | light  | same                                                                | same                                                         | `l-r120-gamma` |

Instance: `node verification/src/scratch/main.ts up --evidence …`, then
`mao plugins enable integration-queue`, then
`mao config set integration-queue.fleet '{"queue":"…/land-queue.txt","ledger":"…/ledger.tsv"}'` (the fixture copy), then
`shot --at '/?view=integration-queue-fleet' --expect l-r120-gamma --viewport both`, then `down` by its recorded process
group. Scripted model, sealed home: no tokens, no live queue read.

What the fixture shows: `l-r120-gamma` running in lane 2 on `cachyos-x8664-alex` on top; `l-r120-alpha` refused (its
`CONFLICTS …` folded behind "Why"); `l-r120-beta` queued behind it. A queued line's ledger detail is who queued it, so
it folds nothing.

## Reference

`reference-github-merge-queue-view.png` — GitHub's own merge queue view, from the GitHub Docs article
[Merging a pull request with a merge queue](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)
(image `/assets/images/help/pull_requests/merge-queue-view.png`). Kept for the morning council to compare layout and
density side by side; it is GitHub's screenshot, not ours, and its copyright stays GitHub's.

Not captured here: the dark cells and a hover/pressed state (the council's morning pass can take them from the same
fixture), and the folded-open state (a second `shot` would need a click selector the row does not expose yet).
