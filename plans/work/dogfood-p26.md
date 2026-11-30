# dogfood P26: maocode's agent refuses a claim on the Tasks screen's own placeholder row

A dogfood session on the Mistral Vibe runtime in the `gp26-dogfood-tasks` worktree: the task below was handed to maocode's
own agent, the supervisor committed only what the agent produced and recorded where the harness got in the way.

**Task** (verbatim from [quality-l-tui.md](quality-l-tui.md) #5). On `/tasks` with no task published, `c` on
`○ no tasks published` sends `tasks.claim` with `task: ""` and prints `Expected a value with a length of at least 1 …
Pass input matching the tasks.claim input Schema`. Expected: "nothing to claim yet: publish a backlog item as a task
first" with the command.

**What landed.** `plugins/task-collab/src/tui/tasks.ts` (`claimInput` and `verifyInput` refuse a row that names no task —
one shared `publishFirst` sentence holding both commands — before the input reaches the kernel) and one new frame case in
`apps/tui/test/screen-tasks.test.ts` (opens `/tasks` on a fresh installation with backlog and task-collab on, presses `c`,
asserts the screen's own refusal, then `v` twice for the verification's refusal). Red first, verbatim from the run on
unchanged code:

```
Error: no frame showing the claim refusal after 10 s; last frame:
┌─ tasks.claim failed ─────────────────────────────────────────────────────┐
│ Expected a value with a length of at least 1                             │
│   at ["task"] → Pass input matching the tasks.claim input Schema;        │
│ tools.list shows its JSON Schema.                                        │
│ ↑↓ scroll · c copy · [esc] close                                         │
```

The refusal now renders in the screen's own error slot, under the list:

```
 ! nothing to claim yet: publish a backlog item as a task first: `mao tool backlog.create title="…"`,
```

**Checks.** `pnpm exec vitest run apps/tui/test/screen-tasks.test.ts plugins/task-collab/test/task-collab.test.ts` →
7 passed (2 + 5). `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
`node --run features:check` → all current.

| #  | Friction                                                                                                                                                                                                                                                                        | Severity | Evidence                                                                                      | Cheapest fix, and the seam                                                                                                                                                                                                                                                |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `r` and `⏎` on the same placeholder row still send `{ task: "" }` and get the Schema error back: the order named `claimInput`/`verifyInput`, so the two read actions keep the defect. One placeholder row, two behaviours.                                                       | Medium   | `plugins/task-collab/src/tui/tasks.ts:166,175` (the two inputs that still pass `keyOf(row).task` through) | One `taskOf(row)` helper that refuses an empty `task` for all four inputs, and the screen's four actions use it. Seam: `keyOf`/`publishFirst` in the same file.                                                                                                            |
| 2  | An input the screen accepts but the operation's Schema rejects replaces the whole screen with an `OpResult` error overlay: the list and the key footer disappear and the person reads kernel jargon. A screen's own refusal keeps both. The L21 fix (`90ee440b`) covered the specs that decode their row; nothing covers a Schema the spec does not share with the operation. | Medium   | `apps/tui/src/app/update.ts:878-899` (the `ScreenAction` → `run` path), `apps/tui/src/app/view.ts:538-539` | Validate the input against the operation's own Schema where the screen has `model.tools` (the descriptor is already loaded for `after: 'form'`), and put a mismatch in `overlay.error` instead of running it. Seam: `screenActionOf` / `run`.                          |
| 3  | A screen's `error` is one fitted line (`Text.fit`), so the next step has to sit in the first ~70 columns or it is cut. The two refusals had to be written with the command early and a shared prefix constant to fit.                                                        | Low      | `apps/tui/src/app/view.ts:538-539`                                                             | Wrap the error over the two rows above the footer, as `Text.wrap` already does for `model.error` (`view.ts:89`). Seam: the `Screen` overlay painter.                                                                                                                       |
| 4  | The existing screen test only walked the happy path (publish → claim → verify), so the empty board — the first screen a new installation sees — was never pressed. Two QA sessions found the defect; no test could have.                                                        | Medium   | `apps/tui/test/screen-tasks.test.ts` before this change (one case)                              | Make it the recipe's default: every screen whose rows include a placeholder gets one refusal case per key, like `apps/tui/test/screen-empty-refusal.test.ts` does for skills and config. Seam: the dogfood and TUI-screen recipes.                                       |
| 5  | The dogfood recipe cites `.tmp/briefs/e/dogfood-e5.md`, absent in this worktree, so the session rules came from the order (same finding as [dogfood-k23](dogfood-k23.md) #7).                                                                                                   | Low      | `ls .tmp/briefs/e/` → no such directory                                                        | Ship the brief inside the order, or point at a path that exists in a fresh workspace. Seam: the order template.                                                                                                                                                            |
| 6  | "Record model/time/tokens as the runtime reports them" has no answer on a fleet executor: the session sees wall-clock per step (the two vitest runs above: 42 s with the boot before the fix, 19 s after) but no token or model accounting for its own turn.                     | Low      | this file; no counter in the executor's context                                                | Expose the turn's usage where a session can read it (`runs.inspect` / `mao traces get` on the session's own run), and name that command in the recipe. Seam: the runtime's usage accounting.                                                                              |

**Fit.** The task suited the agent: the seam was exactly where the QA report said, a throwing `input` already lands in the
screen's error slot, and the failing frame was reproducible in one press. The friction is in the surrounding shape — one
placeholder row with four keys, an error slot one line tall, and no test that presses a key on an empty board.
