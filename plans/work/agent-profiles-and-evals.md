> Status (2026-12-04): **Validated by the maocode lead; steps 1–3 built** (presets with call rules, role templates, the
> evals plugin's first slice). Owner round 17 item 11. Resume here: the first real-model eval (§9 row 1).

# Plan: agent templates mapped to routes, and an eval plugin to prove them

## 1. What the owner asked

Recommend agent profiles by model strength (designer on Claude, executor on DeepSeek 4.1 Flash or Terra, planner on
Sol, Opus or Terra, cheap executor on GPT Luna…) with restricted tool presets; say whether they are a plugin of their
own or part of `agents`. Then a benchmark plugin: the same task with and without a profile, on another model, at
another effort, and combinations, isolated (no memories unless memory is what is measured). Research, validate with
the maocode lead, build only if it is worth it.

## 2. What exists (main@origin + this branch)

1. **Agents** (`plugins/agents`, `agent-loop.agents`): handle, brief, model, reasoning effort, tool preset, on/off. On
   this branch an agent also has an account and ordered fallbacks, each switchable (`ModelRequest.fallbacks`).
2. **Presets** (`plugins/agent-presets`): role prompt, model, tool policy (`allow`/`deny` patterns), approvals,
   `maxSteps`; built-ins `reviewer` and `planner` (read-only tools). A preset only narrows tools, never adds.
3. **Runtimes** (`plugins/agent-runtimes`): Claude Code, Codex, OpenCode, Copilot, Vibe CLIs as external agents, one
   profile per account (golden rule 7). The native loop calls API-key providers (`opencode-go/deepseek-v4.1-flash`).
4. **Best-of-N** (`plans/work/best-of-n.md`): one task, N candidates in their own workspaces from one pinned base, each
   with its own agent and model, evidence per candidate (diffstat, checks, cost, tokens), a person picks.
5. **Usage and traces**: every model call records tokens and cost (`usage.record`), every turn has spans, route
   attempts are recorded per step (`step:<n>:routes`).

## 3. How others do it

| Tool | Profile = | Tools | Model | Taken |
| ---- | --------- | ----- | ----- | ----- |
| Claude Code subagents ([docs](https://code.claude.com/docs/en/sub-agents)) | Markdown file + frontmatter: description, tools / disallowedTools, model, permissionMode, maxTurns, skills | allow or deny list; omitted = inherit | per agent, `inherit` allowed | description drives auto-delegation; deny-list form |
| opencode agents ([docs](https://opencode.ai/docs/agents/)) | `mode: primary / subagent / all`, model, temperature, tools map, permission | `{ write: false }` toggles | per agent | primary vs subagent split; built-in `build` / `plan` / `general` |
| Codex profiles ([guide](https://aicoding-guide.com/en/posts/codex-config-toml/)) | `[profiles.x]` in config.toml: model, reasoning effort, approval policy, sandbox | sandbox mode, not a tool list | per profile | effort + sandbox per profile |
| Cursor custom modes ([changelog](https://cursor.com/changelog/0-48-x)) | name, icon, shortcut, model, tool toggles, instructions | checkbox per tool | per mode | compact editor, model per mode |
| Inspect AI ([docs](https://inspect.aisi.org.uk/)) | task = dataset + solver + scorer, sandbox per sample | sandboxed `bash()` | `--model` per run | task / solver / scorer split, sandbox per sample, logs |

maocode already has every piece of a "profile": agent = identity + routes + effort + preset, preset = tools + role.
So templates are **agents created from a template**, not a third concept.

## 4. Recommended templates

Route names are as the owner gave them; exact ids come from `mao models list` and `mao agents list` on the owner's
install (open question 1). "Routes" = the agent's ordered model list (this branch): first runs, next take over on a
rate limit or outage.

| Template | Job | Routes (first → fallbacks) | Effort | Preset (tools) | Why this model |
| -------- | --- | -------------------------- | ------ | -------------- | -------------- |
| `designer` | UI, copy, visual polish from screenshots | Claude Opus (Claude Code profile) → GPT-6.1 Terra | high | `designer`: read + edit web files, browser screenshots, no `jj` history edits, no installs | strongest taste and vision; Terra as a second eye |
| `planner` | read-only plan: goal, chunks, failing-first tests | Sol → Opus → Terra | high | built-in `planner` (read-only, 30 steps) | long-context reasoning; never edits |
| `executor` | carry out a written plan chunk | DeepSeek 4.1 Flash → Terra | high | `executor`: fs, shell (scoped), tests, `jj` describe/new, no push, no config writes | cheap, 1M context, good at mechanical plans |
| `cheap-executor` | one small mechanical chunk, a rename, a regen | GPT-6 Luna → DeepSeek 4.1 Flash | medium | `executor` + `maxSteps: 40` | cheapest route that follows a precise plan |
| `reviewer` | rank findings in a diff | Opus → Terra | high | built-in `reviewer` (read-only, `approvals: ask`) | finds what the executor missed; read-only |
| `researcher` | compare references, read docs, write a note | Terra → DeepSeek 4.1 Flash | medium | `researcher`: read, web fetch/search, `memory.search`, writes only under `plans/` | cheap broad reading |

Presets to add next to the two built-ins: `designer`, `executor`, `researcher` (tool policies above). Keep them as
**built-in presets with no model**, and the templates as **agents** that name a preset and routes, because a route is
an account the user has and a preset is not.

### Where they live

1. Presets: `plugins/agent-presets/src/builtin-presets.ts` (three entries; pinned-list tests update).
2. Templates: a `templates` list in `plugins/agents` and one operation `agents.templates` (query: the templates with the
   routes this install can actually call, from `models.list` + `accounts.list`) plus `agents.save { from: <template> }`.
   The Agents panel's New agent becomes a split button: blank, or one of the templates (DSH's agent start dialog,
   Raycast's "Create from template"). No separate plugin: a template is an agent draft, so `agents` owns it.
3. Off by default nothing: a template creates nothing until the person picks it.

Not built now: the routes are account-specific and the preset tool lists need the lead's yes (they decide what an
executor may do). Building both is about one revision each (presets ~60 lines + pinned lists; templates op + panel
split button ~200 lines + tests).

## 5. Eval plugin design (`plugins/evals`, waits for the lead)

### Goal

Measure, not guess, whether a profile pays: the same task × (profile on / off) × model × effort, with the cost and the
time each took, on isolated homes, so "Flash executor with preset X is as good as Terra at a fifth of the cost" is a
number with a command behind it (AGENTS.md "Performance: measure first", writing-plugins rule 1).

### Shape (Inspect's task / solver / scorer split, on maocode operations)

1. **Suite** (data, `.maocode/evals/<suite>.json` or a plugin's config): cases, each = `{ id, task (prompt), fixture
   (a repo snapshot: a jj revision or a tarball artifact), checks (commands that must pass), rubric (optional) }`.
2. **Matrix**: `{ agents | templates, models, efforts, presets: [on, off], memory: off | seeded, repeats }`. The cross
   product is capped (`maxRuns`, default 24) and the call states its estimated cost before it starts.
3. **Run** (`evals.run`, mutation, durable workflow so a crash resumes without repeating finished cells, golden rule 14):
   each cell gets a **scratch home** (`MAOCODE_HOME` under the run's directory, the verify-maocode scratch pattern), a
   **workspace** from the fixture (`workspaces.create`, like best-of-N), memory **off** unless the matrix says
   `seeded` (then the seed notes are loaded and nothing else), no access to the user's home or other threads. The
   cell runs `agent.run` and waits for the turn to settle, with a wall-clock and a step budget.
4. **Score** (contributions, so a plugin adds a scorer): `checks` (each command's exit code, the default), `diff`
   (diffstat, files outside the allowed paths), `rubric` (a reviewer agent grades against the rubric: opt-in, it
   spends tokens), `trace` (steps, tool errors, route failovers from `step:<n>:routes`). Cost and time come from
   `usage.report` and the run's spans, never from wall-clock assertions.
5. **Report** (`evals.report`, query; `mao evals report`, web panel): a table per case of cells × (pass, score, cost,
   tokens, time, steps), the Pareto front (best score per cost), and the diff between two runs of the same suite.
6. **Cleanup** (golden rule 13): every scratch home and workspace names the eval run as owner and is removed when the
   run is archived; a failed cell keeps its workspace until the person looks.

### Isolation rules

1. One scratch home per cell; no shared memory, presets, skills or agents beyond what the cell names.
2. The fixture is pinned by content hash; the result records it.
3. External CLIs run on their own per-account profile copies (never the user's live profile), or the cell is skipped
   with the reason.
4. Model calls go through the normal routes, so cost lands in `usage` under the eval run's correlation id.

### Cost control

Off by default (spends tokens). A run states its estimate (`models.list` prices × a per-case token guess) and needs
`confirm: true` above a threshold (`evals.maxCostMicros`). `repeats` defaults to 1; variance needs 3.

### Reuse

Best-of-N already creates N workspaces from one base with one agent each and gathers evidence: an eval run is a
best-of-N batch per case with the matrix as its candidate list, plus isolated homes and scorers. Build `evals` on
`bestof.*` once that lands rather than a second fan-out.

## 6. Steps if the lead says yes

1. Presets `designer`, `executor`, `researcher` (failing-first: `agentPresets.list` lists them; a `designer` turn
   cannot call `jj.push`).
2. `agents.templates` + `agents.save { from }` + the panel's New agent split button (failing-first: a template's
   routes drop the ones this install cannot call).
3. `plugins/evals`: suite schema and `evals.run` over one case, one cell, `checks` scorer (failing-first: a fixture whose
   check fails scores 0).
4. Matrix, isolation (scratch home per cell), cost estimate and confirm.
5. Report panel and CLI; Pareto front; run-to-run diff.
6. First suite: five maocode chunks from past plans with known-good diffs (the executor briefs), run on Flash, Terra,
   Luna × preset on/off × effort medium/high.

## 7. Decisions

| Decision | Status |
| -------- | ------ |
| Templates are agent drafts owned by `agents` (`agents.templates`, `agents.save { from }`), not a new plugin. | DECIDED |
| Each template is a role + a preferred route list; the first callable route is the model, the rest fallbacks, never one hardcoded model. | DECIDED |
| Presets stay model-free; restrictions are `tools.rules` call rules whose refusal names how to grant the call. | DECIDED |
| Executors: no push, no config/plugin/account writes, no installs, no secret reads; file tools stay inside the workspace, a shell is held to it by `tools.sandbox` mode `enforce`. | DECIDED |
| Planner routes: Opus, then GPT-6.2 Sol on each Codex account, then Terra. Cheap executor: DeepSeek 4.1 Flash on every account, Luna last. | DECIDED (owner) |
| A template's Sol route is the newest Sol each account's CLI lists (`{ account, prefer: [6.2, 6.1, 6] }`), 6.2 when nothing lists that account's models. | DECIDED (maocode lead, 2026-12-05) |
| Roles `qa-tester` (drives the app like a user, writes findings, never product code) and `lead` (plans, delegates, integrates, lands; host-default tools). | DECIDED (owner) |
| `evals` is a plugin, off by default, cost-gated per run and per eval, one scratch home + workspace per run, results in a stored table. | DECIDED |
| Skill evals, and a `skill-eval-builder` role launched from a button next to a skill with no evals. | CANDIDATE |
| A `role-maker` role (a button on every role, itself included) that tunes a role's tools, skills, MCP servers, instructions, model and effort from its eval results. | CANDIDATE |

## 8. Deferred from the first evals slice

| Item | Status | Why |
| ---- | ------ | --- |
| Real-model runs: give each scratch home the accounts its configuration needs (per-account profile copies, never the live profile) | DONE (2026-12-05) | `evals.accounts`: each run copies the CLI's own credential file into a private profile, registers it under the same id, writes a rotated copy back, and drops it with the scratch home. First real eval below (§11). |
| A template's brief and preset reach a CLI-backed agent | OPEN (gap) | `agent-runtimes` gives an external agent no maocode system prompt and no tools (`infoOf`: `systemPrompt: ''`, `tools: []`), so on a subscription route a role is only its model. Fix: pass the brief as the CLI's system or appended prompt, and map the preset to the CLI's allowed-tools flags where it has them (Claude Code `--append-system-prompt`, `--allowedTools`). Evals put the brief in the prompt until then. |
| DeepSeek 4.1 Flash configurations in the real eval | DONE (2026-12-05) | The OpenCode credential files on the Mac (`~/.local/share/opencode`, `bb-ai-accounts/opencode/*`) are stale copies the gateway refuses; DSH's working Go keys live in DSH's own account store. Run from the DSH accounts import (`accounts.importFrom { source: 'dsh' }`, not landed then): `evals.accounts` registers `opencode-go-alex` in each run by its `secret:` reference, resolved read-only at call time (§11). |
| Estimates for CLI-backed agents | OPEN | Task token guesses (15–20k in) fit the native loop; a Codex CLI turn read 17–88k (mostly cached), so the uncached API-equivalent upper bound was 2.5× the estimate. A budget does not stop a CLI turn either (no `models.invoke` call). Next: an overhead per agent in the estimate, and the cached tokens in each row. |
| Reasoning effort as a configuration axis | DEFERRED | `mao chat` has no effort flag; it needs one, or the run sets the agent's effort in its home first. |
| Rubric scorer (a reviewer grades against a rubric), Pareto front, run-to-run diff, web panel | DEFERRED | The checks scorer and the table answer the first question (pass, cost, time per configuration). |
| Evals built on `bestof.*` | REJECTED | A best-of batch shares one installation; an eval needs a home per run so nothing leaks between configurations. |
| Concurrent runs | DEFERRED | Sequential runs keep wall times comparable; a `concurrency` knob once runs are real and slow. |

## 9. Open questions

1. The exact route ids for Opus, Sol, Terra, Luna and DeepSeek 4.1 Flash on the owner's install, and which account
   pays each (`mao models list`, `mao agents list`).
2. What an `executor` may do without asking: shell commands, `jj new/describe/squash`, installs? (proposed: no push,
   no config writes, no installs.)
3. Should the eval's rubric grader be a fixed model (Opus) so scores compare across runs?

## 10. Candidates: skill evals and the role-maker

Recorded, not built (`CANDIDATE`, the maocode lead's guards, 2026-12-04):

1. **Skill eval sets** live next to the skill and are versioned with it.
2. **`skill-eval-builder`** (a button next to a skill with no evals): its edits come out as a revision for review; a hard
   budget per run is shown before it starts; it stops after 3 iterations without improvement; held-out scenarios the
   builder never sees decide whether it improved.
3. **`role-maker`** (a button on every role, itself included): it applies a change to a role's tools, skills, MCP
   servers, instructions, model or effort only when the held-out A/B beats the current role on pass rate at equal or
   lower cost **and** the owner approves through a person-only approval card.
4. Also candidates, indexed in [31-deferred](../31-deferred.md#agent-roles-and-evals): eval-driven model order inside the
   owner's tier rules, periodic regression evals, a last-run badge, and a content hash per eval run.

## 11. First real eval (2026-12-05)

### Codex CLI, account `codex-alex2` by copy

The templates' own fallback routes, run first while Flash had no account (§8). Brief in the prompt, preset applied (native
tools only), effort not passed. Hard budget shown first: estimate 72 050 µ$ + 48 000 µ$ API-equivalent, accepted
exactly; 100 000 µ$ per run. Spent: subscription quota, 0 $ cash.

| Config | Model | Tasks | Pass | Tokens in / out | Time (with ~15 s setup per run) | API-equivalent, uncached upper bound |
| ------ | ----- | ----- | ---- | --------------- | ------------------------------- | ------------------------------------ |
| executor | gpt-6.1-terra | 3 | 3/3 | 243 534 / 1 609 | 218 s (73 s per run) | 0.25 $ |
| cheap-executor | gpt-6-luna | 3 | 3/3 | 149 476 / 771 | 175 s (58 s per run) | 0.015 $ |
| planner | gpt-6.2-sol | 1 | refused (CLI 0.159.2 too old, see below) | 0 | 37 s | 0 |
| planner | gpt-6.1-sol | 1 | 0/1, by role | 16 849 / 187 | 45 s | 0.036 $ |

Reading: on one-file tasks the cheap executor passes as often as the executor at about a sixteenth of the
API-equivalent cost and a fifth less time, so these tasks do not separate the two; harder tasks will. The planner
left `package.json` untouched, as its brief says ("plan, do not build"), so its file check fails by design. No
instruction or preset change was warranted, so nothing was rerun.

**Corrected 2026-12-05:** the `gpt-6.2-sol` refusal (`model_not_in_accessible_catalog`) is the CLI's version, not the
account. The Codex server filters each CLI's catalog by its client version; the eval spawned `codex` from `PATH`, the
Nix profile's `codex-cli 0.159.2`. Proof, one `model/list` on `codex app-server` with only a copy of `codex-alex2`'s
`auth.json` in a scratch `CODEX_HOME`: 0.159.2 lists `gpt-6.1-terra, gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna,
gpt-5.6-luna` (its `models_cache.json` records `client_version: 0.159.2`); 0.174.0 (npm latest) lists `gpt-6.2-sol` and
`gpt-6.2-astra` first, same file. The live profile `~/.codex-dshx/codex-alex2` gives the same answer as the bare copy, so
the per-run copy (no `config.toml`, no cache) is not the cause. DSH serves `gpt-6.2-sol` on `codex-emialex` and
`codex-alex2` (77 and 74 successful records in its serving store). Fixes: update Codex in the Nix setup; a Codex
refusal of this kind now names `codex --version` and the update as the next step; and the templates pick each
account's Sol from what its CLI lists, so an old CLI falls to 6.1 Sol instead of losing the route.

### DeepSeek 4.1 Flash, native agent loop, account `opencode-go-alex` by reference

The templates' first route. Brief in the prompt, preset applied (the native loop honours it), effort not passed. Hard
budget shown first: estimate 19 020 µ$, accepted exactly; 20 000 µ$ per run, held by the budgets plugin in each run's
home. Spent: 9 410 µ$.

| Config | Tasks | Pass | Cost | Tokens in / out | Time (with ~10 s setup per run) |
| ------ | ----- | ---- | ---- | --------------- | ------------------------------- |
| executor (Flash) | 3 | 3/3 | 4 905 µ$ | 143 068 / 2 611 | 83 s (28 s per run) |
| cheap-executor (Flash) | 3 | 3/3 | 4 505 µ$ | 96 297 / 872 | 70 s (23 s per run) |

Reading: Flash passes every task under both roles at under a cent for six runs, about 2.5× faster than the Codex CLI
routes. The cheap executor's shorter brief used a third fewer input tokens and a third of the output for the same
result. Nothing failed, so no brief or preset changed and nothing was rerun; the next eval needs harder tasks (a
multi-file change, a failing test to fix) to separate the roles.
