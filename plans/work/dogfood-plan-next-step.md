# dogfood PLAN-NEXT-STEP: the plan screen names the in-app way to open a thread (2026-12-01)

A dogfood session in this worktree (`/home/astahmer/fleet/wt/gq89-plan-next-step`, a plain git worktree): the task below
was handed to maocode's own agent, the supervisor committed only what the agent produced and recorded where the harness
got in the way. The same summary is in `~/fleet/notes/notes-gq89-plan-next-step.md`.

**Task (verbatim, `/tmp/q89/task.md`, 70 lines).** "`plugins/agent-plan/src/tui/plan.ts` is the TUI `/plan` screen. With
no thread open its single row says `open one with mao threads list, then /plan reads its steps`, and Enter on a row that
names no step throws ``there is no step to read yet: `mao threads list` opens a thread, and the agent writes its plan
with todos_write``. But `mao threads list` only lists threads, it does not open one. The in-app way to open a thread is
`esc`, then `shift+tab` twice to reach the thread list and `enter`; sending a message to the composer also creates and
opens one." Followed by step 1 (write `plugins/agent-plan/test/plan-next-step.test.ts` with the two cases, name and
assertions given in full, then run it and confirm both fail on the unchanged source) and step 2 (the three exact strings,
`if (key.threadId === noThread)` before `if (key.step === 0)`, the no-plan row unchanged).

**How it ran.** One scratch home (`MAOCODE_HOME=/tmp/q89-home`), one worktree, one headless turn:

```text
$ MAOCODE_HOME=/tmp/q89-home node apps/cli/src/main.ts plugins enable agent-runtimes
enabled agent-runtimes
  generation 3: +agent-runtimes-claude-code +agent-runtimes-codex +agent-runtimes-copilot +agent-runtimes-opencode +agent-runtimes-vibe

$ MAOCODE_HOME=/tmp/q89-home node apps/cli/src/main.ts -p "$(cat /tmp/q89/task.md)" \
    --agent vibe --yes --permission-mode full-access --output-format json
```

- **Model:** `deepseek-v4-1-flash-1017` (the one authorized bounded model: the Vibe CLI's own subscription sign-in,
  `~/.vibe/config.toml`), reached through maocode's `vibe` external-agent runtime. No API key, nothing billed
  (`total_cost_usd: 0`).
- **Time:** started `01:49:44`, `duration_ms: 59361` (~59 s), one turn, `state: completed`.
- **Tokens (as reported):** `input_tokens 401085` (of which `cached_tokens 386816`), `output_tokens 4900`.
- The test file the agent wrote is the one landed, unedited apart from `node --run fmt`, which changed nothing.

**What landed** (two commits, the agent's diff):

1. `plugins/agent-plan/test/plan-next-step.test.ts` (new, 46 lines) — the two cases, `assert` from `@effect/vitest`, no
   mocks or casts. Case 2 captures the thrown message once through a small `refusal(threadId)` helper so it can
   `assert.match` it and `assert.notInclude` `mao threads list`, instead of calling `input` twice.
2. `plugins/agent-plan/src/tui/plan.ts` (`+3/-2`):

```diff
-        detail: 'open one with mao threads list, then /plan reads its steps',
+        detail: 'esc, then shift+tab to the thread list and enter opens one, or send a message to start one; /plan then reads its steps',
@@ input of the single Enter action
-        if (key.step === 0) throw new Error('there is no step to read yet: `mao threads list` opens a thread, and the agent writes its plan with todos_write')
+        if (key.threadId === noThread) throw new Error('no thread is open: esc, then shift+tab to the thread list and enter opens one')
+        if (key.step === 0) throw new Error("there is no step to read yet: the agent writes this thread's plan with todos_write as it works")
```

The supervisor then updated `apps/tui/test/screen-plan.test.ts:79` to `assert.include(…, 'shift+tab', 'the row names the
in-app way to open a thread')` and regenerated `apps/tui/test/__screens__/flow-plan-no-thread-80x24.txt` with
`node_modules/.bin/vitest run apps/tui/test/screen-plan.test.ts -u`.

**Red first, on unchanged code** (both cases, assertion failures, no import error):

```text
$ node_modules/.bin/vitest run plugins/agent-plan/test/plan-next-step.test.ts
 × no thread open: the row and Enter name the in-app thread list, not a CLI listing
   AssertionError: expected 'open one with mao threads list, then …' to include 'shift+tab'
 × a thread with no plan: Enter says the agent writes it
   AssertionError: expected 'there is no step to read yet: `mao th…' to match /the agent writes this thread's plan with todos_write/
 Test Files  1 failed (1)   Tests  2 failed (2)
```

The supervisor re-ran that red itself (`git checkout -- plugins/agent-plan/src/tui/plan.ts`, run, restore), so the red
is not only the agent's claim. **Green** after the fix: `2 passed`.

**Before / after `flow-plan-no-thread-80x24.txt`** — one line of the frame moves:

```text
-│ │ › No thread open open one with mao threads list, then /plan reads its s… │ │
+│ │ › No thread open esc, then shift+tab to the thread list and enter opens… │ │
```

**Findings.**

| # | Friction                                                                                                                                                                                                                                                                                                                                    | Severity | Evidence                                                                                              | Cheapest fix / seam                                                                                                                                                                                                                                     |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The order says "hand this to maocode's own agent", but a fresh scratch home cannot run one: `--agent vibe` fails with `AgentNotFound` until someone runs `plugins enable agent-runtimes`. The hint names the command, so the recovery is one line — but it is the supervisor, not the agent, that runs it                                                  | Medium   | the first probe: `{"code":"not_found","message":"AgentNotFound (agent vibe)","hint":"… `mao plugins enable agent-runtimes` loads …"}` | Name the enable step in the dogfood order (as `dogfood-r27` did) instead of in the trap. Seam: the fleet dogfood recipe                                                                                  |
| 2 | The recovery text the fix adds does not fit 80 columns: the row is clipped at `enter opens…`, so `or send a message to start one` never reaches a person, and Enter's refusal only repeats the first clause. The detail has no wrap and no full-text view                                   | Medium   | `apps/tui/test/__screens__/flow-plan-no-thread-80x24.txt:7`; `plan.ts:72` (106-char detail)            | Either drop the second alternative from the row and keep it in Enter's refusal, or let the screen open a row's detail on a key. Seam: `ScreenRow.detail` rendering in the TUI list (`apps/tui/src/app/`)                                               |
| 3 | An action learns "no thread is open" only from a sentinel the screen invented (`threadId === 'no-thread'`): `ScreenAction.input(row)` gets the row, no context, so a screen cannot ask whether a thread is open and every such screen re-invents the sentinel | Medium   | `packages/cli-plugin/src/tui.ts:60` (`input`) against `plan.ts:118`                                    | Pass the screen context (the same one `load.input` already receives) as a second argument to `input`. Seam: `ScreenAction` in `packages/cli-plugin/src/tui.ts`                                                                                            |
| 4 | The agent could not typecheck or format its own work: it found no `tsconfig.json` in the plugin and grepped for `.prettierrc*`, concluding the repo has no formatter — the repo's formatter is `oxfmt` with `.oxfmtrc.json` and `node --run fmt`. It shipped correct code by copying a sibling test's import convention | Low      | its report; `.oxfmtrc.json`, `package.json:16`                                                        | The brief in a dogfood order carries `node --run fmt` / `node --run check` (the order's task text here did not). Seam: the dogfood task template                                                                                                        |
| 5 | This order's `Own:` omits `plans/work/README.md` while its rules require a row there for every new `plans/work` file (fifth sighting); the row was added anyway, as the precedent did                                                                                                                                                        | Low      | this order's `Own:` against its rule 4                                                                | Name `plans/work/README.md` in `Own:` for every dogfood order                                                                                                                                                                                            |
| 6 | `assert.throws(fn, /re/)` proves a refusal but hands back no message, so a case that wants both the throw and its text needs a helper that catches it — and a row that silently *does not* refuse then fails on an empty-string mismatch instead of saying "Enter accepted the row" | Low      | `plugins/agent-plan/test/plan-next-step.test.ts:16-25`                                                | Leave it: `refusal` is nine lines and reads fine. Record only so the next test author does not hunt for a return value `assert.throws` does not give                                                                                                     |

**Fit.** The seam held: no new operation, setting or key, one row's text and one action's refusal changed, and the
screen's contract (`rows`, `actions`, `todos.get`) is untouched, so the web chip, `mao todos get` and the generated CLI
show the same plan they did. The cost sits where the screen is thinnest — a row detail that has to carry a recovery path
in 106 characters of a clipped column (finding 2) and an action that cannot see its context (finding 3).
