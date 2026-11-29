# dogfood K23: maocode's agent adds a `.cast` export to replays (2026-11-29)

A dogfood session on the Mistral Vibe CLI in this worktree: the task below was handed to maocode's own agent, the supervisor
committed only what the agent produced and recorded where the harness got in the way. This file is the report copy; the
same table is in `~/dogfood-k23-REPORT.md`.

**Task.** TRACKER S11 "replay extras": `mao replay export <file.maoreplay> --cast <out.cast>` writes an asciinema v2 cast
from the recorded frames, offline (no kernel), with a test.

**What landed.** `apps/tui/src/replay/cast.ts` (a tape's frames → asciicast v2 NDJSON: a header, one `o` event per frame
carrying the loop's own bytes, an `r` event before a resized frame's repaint, optional `offsetsMillis`, `none` for a tape
with no frame) and `apps/tui/test/replay-cast.test.ts` (5 tests, red first: 4 assertion failures on an empty cast, then
green). `pnpm exec vitest run apps/tui/test/replay-cast.test.ts apps/tui/test/replay.test.ts
apps/tui/test/replay-viewer.test.ts` → 13 passed. `node --run typecheck`, `node --run lint`, `node --run fmt:check`,
`node --run regen -- --check` and `node --run features:check` → all current.

**What is blocked.** The verb. `mao replay export` is not wired, because the three files it needs are outside this order's
`Own:` list. Finding 1.

| #  | Friction                                                                                                                                                                                                                                | Severity | Evidence                                                | Cheapest fix, and the seam                                                                                                                                    |
| -- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | The `Own:` list (`apps/cli/src/commands/replay.ts`, `cast.ts`, the test, this file) excludes every file a verb needs: the `replay` group is declared in `cli.ts`, its row is in `command-table.ts`, and `@maocode/tui` exports only its index. The agent could write the writer but not expose it | High     | `apps/cli/src/cli.ts:1455-1494`, `apps/cli/src/command-table.ts:191-213`, `apps/tui/src/index.ts:8-10`, `apps/cli/test/obvious.test.ts:12` | Add those three paths to `Own:` in a follow-up order. Seam: `Command.withSubcommands` on the existing `replay` group, one `command-table` row (`replay export`), one `toCast` export from `index.ts`; a bare group must then print three verbs (`obvious.test.ts`). |
| 2  | Frames are not in the payload: a `render` record holds a frame index only, so an exporter must re-fold the archive — and the only fold that hands back frames needs a `Terminal`.                                            | Medium   | `apps/tui/src/replay/writer.ts:37`, `viewer.ts:82-90`   | Add a terminal-free `tuiReplayFrames({ archive, color })` beside `openTuiReplay` that returns `run.frames`, and build the viewer out of it. Seam: `player.ts`'s `TuiReplay.run`.                     |
| 3  | `TuiFrame` carries no time, so the export cannot read the recording's own timeline from the frames; the cast's times are an option the caller has to invent.                                                                | Medium   | `apps/tui/src/replay/frames.ts:20-26`                   | Put `offsetNanos` on `TuiFrame` (the recorder knows the record's offset when it paints) and drop `offsetsMillis` from the export. Seam: `makeFramePainter`.                                            |
| 4  | `@maocode/tui` exports the single path `.`, so every new replay module costs an `index.ts` line, and `index.ts` is in no order's `Own:` list.                                                                                | Medium   | `apps/tui/package.json:10-12`, `apps/tui/src/index.ts`  | Export the replay modules as subpaths (`"./replay": "./src/replay/index.ts"`) so a new file is a new export, not an edit to a shared one, or keep `index.ts` in the `Own:` list of replay orders. |
| 5  | For a new module the first red is "Cannot find module", which the land protocol does not accept as red (it wants an assertion). The agent had to land an export skeleton to get one.                                          | Low      | first run of `apps/tui/test/replay-cast.test.ts`        | Say it in the recipe: for a new file, land the skeleton and the test in one revision and record the assertion red on the skeleton. Seam: the order template.                                        |
| 6  | `pnpm exec vitest run <file>` is green while `node --run typecheck` is red: a wrong type on a new signature only showed up in the typecheck gate (`readonly [T, ...T[]]` vs `readonly T[]`).                                | Low      | typecheck output on `replay-cast.test.ts:75,94,103,114` | Nothing to fix in the product: name typecheck first in the order's check list, before vitest.                                                                                                       |
| 7  | The brief path the order cites, `.tmp/briefs/e/dogfood-e5.md`, does not exist in an executor worktree, so the session rules were inferred from the work order itself.                                                        | Low      | `ls .tmp/briefs/e/` → no such directory                | Ship the brief inside the order, or point at a path that exists in a fresh workspace.                                                                                                            |

**Fit.** The writer half suited the agent: a pure function with a real seam (`frames.ts`), a VT interpreter already in the
test harness to prove "the events end on the last frame's cells", and asciicast v2 small enough to validate with three
Structs. The verb half did not: the order's own scope forbids it, and no in-`Own` seam parses argv for a local group.
