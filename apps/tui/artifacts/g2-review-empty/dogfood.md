# Dogfood report: notrecode's agent asked to make an empty `/review` truthful

One `notre -p` turn (`run 2beab682`), 2026-11-30, on a scratch home and a scratch jj repository, through the installation's
adopted Mistral Vibe login — no provider token was created or read.

## The session

| what         | how                                                                                                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| route        | `notre accounts adopt` found `~/.vibe` (a CLI login already authorised), `plugins enable ai-accounts` and `plugins enable agent-runtimes`, `config set agent-loop.defaultAgent vibe`, `config set approvals.mode full-access` |
| home         | `/tmp/gg13-home` (never `~/.notrecode`, never the live server)                                                                                                                                                                |
| repo         | `/tmp/gg13-scratch/repo`: this branch's tree copied with its installed `node_modules`, then `jj git init --colocate` — a real test run inside it takes ~10 s                                                                  |
| prompt       | `dogfood-prompt.md`, the order's task in the agent's own words: read the screen and `clipPatch`, write the failing test, then the smallest change that makes it green                                                         |
| agent report | `dogfood-agent-report.md` (its own words, with the red and green output it read)                                                                                                                                              |

The turn ran its own tools with no refusal: `file_system.read_file` and `file_system.bash` to read the four files,
`write_file` for the test, two `edit`s for the screen, then `vitest run` twice. It finished one run, `completed`, with no
intervention.

## What it produced

- `apps/tui/test/review-empty-patch.test.ts`, read through `reviewScreen.rows(output)` with no terminal: three cases,
  two of them red on the unchanged screen (`expected [] to have a length of 1`). It also asserted `row.data` stays
  `{ threadId }`, so `d` keeps working on both empty rows.
- A first cut of `plugins/reviews/src/tui/review.ts`: an `emptyChangeSet(truncated)` wording function feeding both the
  row detail and the `d` read, a `files.length === 0` branch in `rows`, and a `diffText` branch replacing
  `0 files, +0 −0`. Its own words: "One wording function feeds both the row detail and the `d` pager, so the two can't
  drift."
- Its honest limit: "Unverified: no end-to-end TUI frame of the empty screen was captured (the harness test for that
  would need a fixture answering an empty change set; `screen-review.test.ts` was off limits)."

## What the executor changed in its answer, and why

1. **The real read.** The agent tested the projector only. The shipped test also creates a real jj repository, a real
   thread workspace through `workspaces.create`, and reads `reviews.threadDiff` itself: the clean case is a workspace
   nobody touched (`files: []`, `truncated: false`), and the omitted case is one 130 KB file, which the jj runner clips at
   64 KiB so `clipPatch` cannot keep one whole file and answers `patch: ''` with `truncated: true`. The TUI frames come
   from the same two workspaces, so the artifact is a screen and not a projection of one.
2. **The label.** `○ no changed files` / `○ patch omitted`: the glyph is how this TUI states an empty list
   (`plugins/runs/src/tui/runs.ts`, "○ no runs recorded"), and the row now sits among the same rows.
3. **The detail.** A row's detail column is about 57 columns at 80×24 (`apps/tui/src/app/view.ts` caps the label at 55 %
   of the row), so the command has to come first: `` `notre threads changes <thread> --max-bytes <bytes>` reads it, with a
   larger bound ``. The agent's sentence led with the reason, and the clip would have taken the command with it.
4. **The base.** The clean row and the clean read name the base they match (`base` is empty before a workspace has one,
   so it is optional), and the omitted read names it on its own line.

## Findings the run itself produced

1. Medium: a screen row's detail is clipped, not wrapped: at 80×24 it holds about 57 columns, and at 120×40 about 75
   (`review-omitted-80x24.txt` against `review-omitted-120x40.txt`), so a next step that names a command has to lead with
   it. The runs screen's `nothing has run here yet: …` loses its own command the same way.
2. Low: `reviews.threadDiff` reports `truncated: true` with `files: []`, a state no reader could act on before this
   change; its CLI render (`plugins/reviews/src/exposures.ts`) still prints `0 files  +0 -0  (truncated)` with no hint.
   Out of this order's Own list.
3. Low: the agent and the executor both worked around the same gap — `apps/tui/test/screen-review.test.ts` had no empty
   case to extend, so the empty screen had to be given its own file rather than a fourth case there.
4. Note: the dogfood needed no model account: the adopted Vibe login answered, so `accounts status` saying `unknown` for
   a CLI with no status command did not block the turn (see `notes-next-01-vibe-route.md` for the route's behaviour).
