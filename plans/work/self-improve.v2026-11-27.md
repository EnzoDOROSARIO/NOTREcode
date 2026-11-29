# self-improve — close the loop: session evidence, triggers, validated proposals

Base: `main@origin` = `3f9fdcd49` (`docs(verification): use Linux fleet for heavy executor checks`). Read-only plan;
this file is the only write. Anchors are `main@origin`. User (2026-11-27): "We need a self-improve SKILL or loop for maocode."

## 1. Inventory: what works, what is a stub (read against the code)

| Piece | State | Evidence |
| --- | --- | --- |
| collectors `failures` / `slow` / `runs` / `corrections` | **works end to end.** Synchronous `around` taps on every mutation (`queries` opt-in), `runs.reject`/`runs.retry`, `messages.send` human-after-agent; 240-char redacted excerpts; owners-by-id via `whenLoaded`; a record failure is logged, never fails the call. Built-in, on by default; `apps/cli/test/self-improve.test.ts` proves record → `mao improve signals` table → disable/enable. | `plugins/self-improve/src/plugin.ts` (`timedEach`, `collectorContributions`), `packages/runtime/src/self-improve-builtin.ts` |
| `improve.signals` / `record` / `proposals` / `dismiss` | **work.** Ranking by hits/threads, `recurring` thresholds 2/3, dismissal gates re-proposing until `recurring.hits` fresh events (`countSince > updatedAt`). | `src/store.ts` (`signals`, `latestForKey`, `countSince`) |
| `improve.review` | **rules half works, model half off and unproven.** Rules emit `{target,title,rationale}` only — **never a patch**; the model pass needs `review.enabled` (default false) and has never run against a real provider in maocode. No idempotency guard on "what did the last review propose", no cost accounting. | `src/signals.ts` `ruleProposalFor`, `src/plugin.ts` `runReview` |
| `improve.apply` | **stub for 5 of 6 targets.** A patch is written only for `agents-md`/`skills/**`/`docs/**` **and only when the model produced it**; everything else becomes `accepted` — no proof, no verdict, no revision. | `src/signals.ts` `patchTouchesOnlyGuidance`, `src/plugin.ts` `apply` |
| `agents-md` target | **stub.** "Add guidance for recurring 'x' corrections"; nothing detects a duplicate of an existing AGENTS.md rule, a length budget, or the `applyTo` scoping that `plugins/instructions` supports. | `src/signals.ts:111-116` |
| nothing **runs** the loop | **nothing.** No trigger, no schedule, no call site of `improve.review` outside the skill/CLI: `grep -rn 'improve.review'` → contracts, plugin, docs, skill. | repo grep |
| `.agents/skills/self-improve/SKILL.md` | **works when loaded by a human or agent.** Bounded (3 investigated, 1 implemented), untrusted-evidence rule, target→proof table, verdict vocabulary `helped/hurt/no-observed-effect/confounded`, report template. Gaps: **no session-log input**, no proof step attached to `improve.apply`, cadence is a manual `schedule_create`, no cost cap. | `SKILL.md`, `references/loop.md` |
| session logs of agents working ON maocode | **outside the loop entirely.** Tonight's incidents live only in `thread-410c9f/.tmp/wave5-queue.md` (kept out of VCS by `.gitignore:7 .tmp/`) and `COORDINATION.md`: Terra stopped on 5/7 chunks, `jj new` in the lead's copy moved `@`, `git reset --hard` in a colocated workspace replaced `@`, a budget raise, a VISION ✓ set before the feature worked. None reaches `improve.*`. | `.tmp/wave5-queue.md` 05:40/05:45/06:05/06:45, 07:50 |
| `mao traces`, `runs.inspect`, `usage.report`, `decisions.recent` | **work, not wired.** Nothing in `improve.*` reads them; no proposal links evidence to a span or a run. | `docs/catalog/tracing.md`, `plugins/observability/README.md` |
| `verification/periodic` | **works, unrelated.** External checks only (SDK, accounts); writes no friction. | `verification/README.md` |

Verdict: the **recording** is real; the **review, the proof, the verdict and the trigger** are not.

## 2. Prior art (adopt / adapt / reject — one row per source)

| Item | Source (path @ revision / URL) | Verdict | Why | Where it lands | Proof |
| --- | --- | --- | --- | --- | --- |
| Session-level signals + a per-kind blind-spot table (`tool-error`, `repeated-call`, `slow-tool`, `jj-failure`, `turn-end`, `correction`, `compaction-pressure`, `rework`; session logs are the source of truth) | `~/dev/dshfiles` @`534773f05`: `.agents/skills/self-improve/REFERENCE.md`, `scripts/self-improve-mine.ts` (1059 lines, no LICENSE, same author) | **adopt, adapted** | Per-operation friction cannot see "the agent stopped early" or "the agent moved another session's `@`"; the blind-spot column is the honest part (a legitimately failing test looks like a broken tool) | new `plugins/self-improve/src/patterns.ts`; SKILL step 1 | table test per kind |
| Ledger: one open entry per key; closed entries reopen only on **new evidence**, `reopenWhen`, `regressed` status, `verdict` per experiment | dshfiles `REFERENCE.md#ledger-record` | **adopt** | maocode has half of it (`countSince`). Missing: a `rejected`-by-a-person status distinct from "no new evidence", and a verdict field on the proposal | `store.ts` + proposal Schema | test: a person's dismissal survives unless events pass it |
| Replay with the edit: compare a trajectory to the same task run with candidate `h_i` attached; for each candidate edit replay on real past turns; "expected ask ≠ actual ⇒ the edit does not help"; never report a percentage from a plausible story | dshfiles `SKILL.md` step 5 + `REFERENCE.md` | **adopt** | Only enforcement that fails before and passes after without a benchmark suite | `evals/src/replay.ts` (new), SKILL step 5 | a fixture replay that "does not help" |
| Deterministic `validate()`: skill frontmatter, dead relative links, always-on instruction budget — *this repo already has it* (`tooling/agents-md`, `tooling/caps-ratchet`, `verification/src/features`) | dshfiles `self-improve validate`; maocode tooling | **adopt as the enforcement rail** | The lesson is not "add validate", it is: a rule the loop writes must land on an existing gate or it is skipped under load | `tooling/self-improve` calling the existing checkers | gate test |
| Supervisor role for unattended across-thread work (goal + todos, validate in an isolated workspace, no push/restart without asking, cleanup by named operation) | dshfiles `.agents/skills/afk-thread-supervision/SKILL.md` | **adapt (one rule)** | The lead already plays this role nightly; what the loop needs from it is **"a change is landed only after it passes its own validation, and no push without a human"** | SKILL guardrails | — |
| Memory digests from the thread's own log, no model call when the log has a trail; idle trigger (60 s) | `~/dev/dshfiles/plugins/@dshfiles/memory/docs/digests.md` | **adapt** | A digest of "agents working on maocode" needs no model: the operation table already holds the facts | `patterns.ts` returns the digest text | unit test |
| `goal-stall-guard`: the round driver never looks at what a round produced; pause on no progress instead of blocking | `~/dev/dshfiles/plugins/@dshfiles/goal-stall-guard/README.md` | **adopt (as a signal)** | Terra stopping early after 2 commits is a substitution of no-progress; it needs a *signal*, not a guard, because maocode's stop is a legal outcome | kind `short-answer` | table test |
| Project-level automation triggers (schedule / webhook "start a thread *or* post into an existing thread") | `~/dev/dshfiles/plugins/@dshfiles/project-automations/README.md` | **adapt** | maocode's `triggers` already has `cron`/`operation`/`run`/`webhook`; the retrofit is one JSON spec, not a plugin | `.maocode/triggers/self-improve.json` | triggers test |
| Self-improve on another agent's private session store (`~/.claude/projects/*.jsonl`) | [reddit.com/r/ClaudeAI/…](https://www.reddit.com/r/ClaudeAI/comments/1r1h3c1/i_built_a_selfimprovement_loop_for_claude_code_it/) (undated community post, unverified) | **reject** | maocode has its own `sessions`/`messages`/`runs` operations; reading another tool's store is a parallel concept and a privacy risk | — | — |

### Research (agent self-improvement loops)

| Item | URL | Verdict | Why | Where it lands |
| --- | --- | --- | --- | --- |
| **Reflexion** — verbal self-reflection kept in a small episodic buffer, improves later attempts; critiques the *last* attempt only | <https://arxiv.org/abs/2303.11366> | **reject for the runtime; adapt as one SKILL step** | There is no per-attempt feedback loop here, and an always-on self-critique duplicates the SKILL's step 2. Its useful part: a reflection is small, specific and tied to evidence, not a story | SKILL step 2 ("write the observed behaviour with ids, then the hypothesis") |
| **DSPy** — compile prompts against a metric with labelled dev sets | <https://arxiv.org/abs/2310.03714> | **reject** | No stable task distribution, no dev set, and a metric we cannot label would hide the one fact we need (did the friction stop?) | — |
| **ExpeL** — extract insights by comparing successful and failed trajectories | <https://arxiv.org/abs/2308.10144> | **adopt (adapted)** | Ask for a **pair** (a success and a failure on the same task kind) before proposing a rule; tonights's failures mostly have a sibling success in the same night | SKILL step 2, `patterns.ts` `rework` |
| **Agent Workflow Memory** — induce reusable routines from trajectories into memory | <https://arxiv.org/abs/2409.07429> | **reject** | Trajectory→routine induction needs many similar tasks; maocode has one codebase and human reviewers. Closest real need is served by `.agents/skills/*` + the lead | — |
| **ACE (Agentic Context Engineering)** — contexts as evolving itemised **playbooks**, incremental structured edits (generation → reflection → curation), avoids *context collapse* from whole-prompt rewrites | <https://arxiv.org/abs/2510.04618> | **adopt** | AGENTS.md/skills are exactly such a context: the loop must **append or amend one numbered line**, never rewrite the file, and must account for the always-on token budget | proposal `deletes` + `tooling/agents-md` budget |
| **RHO (Retrospective Harness Optimization)** — coreset of hard past tasks, group rollouts, pairwise self-preference, no validation labels; SWE-Bench Pro 59→78 in one round | <https://arxiv.org/abs/2606.05922> | **adapt, bounded** | Adopt: pick the *hardest* past turns as the coreset instead of the most frequent; one round per retro. Reject self-preference as the acceptance: it is an LLM judging an LLM, so a verdict is `confounded` unless a deterministic check decides | SKILL step 1 ranking + evidence ladder (§3) |
| **PILOT** — live self-improvement: a supervisor that **steers the running worker** and distils skills/memory *during* the run, not after | <https://arxiv.org/abs/2608.26530> | **adapt, one half** | Live steering is already the lead's job; adoption = feed the supervisor's interventions (steers, re-dispatches, "stale expectation") into the signal set. Reject the in-run self-distillation: it edits the harness mid-batch | kind `supervision`, `patterns.ts` |
| SE-Agent / trajectory sampling variance | <https://openreview.net/pdf/814cd78232da3150c1f91b29920f4f2e4d70fb3c.pdf> | **reject** | Multi-trajectory sampling per task is a benchmark cost we do not pay | — |

## 3. Design: a plugin loop *that runs* an agent-skill *that judges*

Both, and the split is the safety property. The **plugin** owns everything deterministic and time-based: record, aggregate,
detect recurrence, fire on triggers, cost-cap, keep one ledger, and refuse a proposal with no proof. It must run while
nobody is watching, so it must be code. The **skill** owns judgement: read the evidence, name a falsifiable cause, write the
change, prove it fails before and passes after, choose the verdict. An agent must do that, and the skill is the contract it
works against. A skill alone cannot fire at 04:00 (today's state: nothing runs); a plugin alone cannot write a test or a
rule it can defend, which is the exact "model maocode's AGENTS.md" failure the current design already refuses.

### The loop

```
signal ──▶ triage (rules, free) ──▶ investigate (one cheap model call, capped) ──▶ proposal (+ proof, + evidence ids)
   ▲                                                                                        │
   │                                                                                        ▼
verdict ◀── proof run (fails-before / passes-after) ◀── one change in a scratch jj workspace ◀── a human or lead approves
   │
   └──▶ memory.note(kind: feedback) so the next session knows why the rule exists
```

1. **Collect** — operations (existing collectors) + patterns (`improve.patterns`, new) + optional trace/run link.
2. **Triage** (deterministic, no model):
   - drop `reported` signals the caller dismissed within the last `review.cooldownHours`;
   - rank by `recurrence × severity × recency` (dshfiles scoring), not by hits alone; keep the `slow` class behind a
     load check (a 30 s call on a machine at load 50 is noise);
   - one proposal per key, existing proposals are refreshed, never duplicated;
   - **bound**: at most `review.maxSignals` (10) candidates per review, and `review.maxProposals` (3) new proposals per
     fire. Zero candidates with no new events → `noop`, no model call, no row.
3. **Investigate** (the SKILL, when a human or a lead thread is present) — evidence, cause, smallest change.
4. **Propose with a proof**, per target:

| Target | The change is | The proof is | Fails before? |
| --- | --- | --- | --- |
| `agents-md` | one numbered item added or amended in `AGENTS.md` (never a rewrite; `deletes:` required for an amendment) | `node verification/src/features/main.ts check` + `pnpm exec vitest run tooling/agents-md`; the budget gate in `tooling/land/gates.ts` | a duplicate/oversized rule → the doc or budget check fails |
| `skill` | a new `SKILL.md` or a reference section | `pnpm exec vitest run tooling/agents-md` (skills index), the skill's own verify block when it has one | today: a skill without an index line fails |
| `lint` (new target) | one rule in `tooling/self-improve/rules.ts` | `<rule>` fires on `fixtures/bad/<rule>.txt`, silent on `fixtures/good/`; wired into `pnpm run lint` | fixture must be added with the rule; the rule is the proof |
| `config` | an option default in `plugins/<p>/src/settings.ts` | a test that reads the default (`SelfImproveOptions` defaults have one) | the old default's test |
| `test` | a regression test in `plugins/<p>/test/` | the test on `main@origin` (red) and on the change (green) — recorded as a `before`/`after` command pair | by construction |
| `plugin-fix` | code in `plugins/<p>/src` | the `test` above | by construction |

   A proposal is **refused** (`rejected: no proof`) when the proof field is missing or its `before` command is not
   reproducible on `main@origin`. The rules engine fills the `before`/`after` command template per target, so an empty
   proof is a schema error, not a model's silence.

5. **Apply / approve** — `improve.apply` refuses without `proof`; it writes into **the loop's own jj workspace**
   (`jj workspace add --revision main@origin`), never the lead's; `tooling/land` remains the only path to `main`, so
   **never auto-merge** is enforced by the absence of a push path, not by a doc line.
6. **Verdict** — `improve.verdict` on the proposal: `helped | hurt | no-observed-effect | confounded | rejected`, plus
   `memory.note({ kind: 'feedback' })` so the next session loads the why. `regressed` reopens the key.
7. **Watch** — the canary: the key's hits over the next `watchDays` (14). A `helped` proposal whose key does not fall is
   demoted to `confounded` at the next nightly review.

### Triggers (all durable, all bounded)

| Trigger | Source (`plugins/triggers`, exists) | Fires when | Bounds | Action |
| --- | --- | --- | --- | --- |
| `si-after-failures` | `operation` on `improve.record` (or `run` `states: failed`) | ≥ `review.minEvents` (default 5) new friction events since the last fire | `rateLimit: 1h`, `where` on kind ≠ `slow` alone, `once: false` | `Invoke improve.review` (rules only) |
| `si-after-correction` | `thread`, `authors: human`, `mention`/`match` fed by the plugin's own `correction:*` event | a human correction right after an agent turn | `rateLimit: 2h`, dedup key = the correction theme | `Wake` the retro thread (a person is present) |
| `si-nightly` | `cron` `0 4 * * *` (tz from the profile) | every night | one fire | `Invoke improve.review`; writes the weekly digest |
| `si-after-land` (opt-in, default off) | `run` on the landing kind | a land finished with a gate failure the proposal predicted | `rateLimit: 24h` | `Invoke improve.verdict` with `hurt` |

Cost caps: `review.maxSignals` 10, `review.maxOutputTokens` 1200, `review.enabled` false by default, and a `budgets`
definition scoped to the loop's participant (`self-improve:retro`, `costMicros`, daily window) so the loop cannot spend
past a ceiling; `budgets.set` refuses a non-human caller, so an agent cannot raise its own cap.

### Inputs

1. Existing friction events (operations, approvals, retries, corrections).
2. **Session patterns** (`improve.patterns`, new; deterministic over `messages`/`runs`/tool calls): `short-answer`,
   `wrong-landing`, `git-head-move`, `budget-raise`, `stale-expectation`, `paused-goal`, `failed-gate`, `supervision`,
   `rework` (ExpeL's pair). Sources named per pattern in chunk 1.
3. Trace/run join: `traces.list` for a `slow:*` key's owner span; `runs.inspect` for a `run-retried` key.
4. Seeded by hand from tonight: the eight rows of §4's ranking become `improve.record` rows in chunk 2 (they are the
   first real evidence the loop has ever had).

### Ranked proposal list (the seeds; each is one validated change)

| # | Friction (tonight) | Smallest change | Target | Proof |
| --- | --- | --- | --- | --- |
| 1 | `wrong-landing`: `jj new` in the lead's copy moved `@` | a `tooling/self-improve` rule: a state-changing `jj` verb targeted at a workspace that is not the caller's (`jj -R <other>`, or `cd <other> && jj new`) | `lint` | fixture bad/good |
| 2 | `git-head-move`: `git reset --hard` in a colocated workspace replaced `@` | rule: `shell.run` / bash strings containing a HEAD-moving git verb, with the only allowlist being `git ls-remote`/`git fetch` (already in the executor brief, unenforced) | `lint` | fixture bad/good |
| 3 | `short-answer`: Terra stopped on 5/7 plan chunks | a `plan-and-delegate` chunk-size rule (≤3 steps, ≤2 files for a small tier) enforced by a plan lint, plus `si-` proposal for routing | `test` + `skill` | plan fixture fails |
| 4 | `budget-raise`: a landing raised a size budget | make `caps-ratchet`'s `Budget-Raise:` trailer mandatory (it is read, not enforced) | `plugin-fix` | a raise without the trailer now fails |
| 5 | `stale-expectation`: VISION ✓ set before the feature worked | `features:check` refuses a ✓ whose `features.json` row has no passing proof file | `plugin-fix` | fixture |
| 6 | `correction:process-complaint` (the lead: answers miss the rules) | one AGENTS.md numbered item, `applyTo`-scoped, with `deletes` accounting | `agents-md` | doc + budget gates |
| 7 | `slow:apps/cli` in-process tests time out | a trace join on the slow key, and a `traces-first` handoff in the proposal | `skill` | proposal names the span |
| 8 | `paused-goal`: a goal stalled a whole night | a stalled-goal signal (`patterns` `paused-goal`) and a config default | `config` | default-read test |

Order: falsifiable causes (1, 2, 4, 5) before proxies (3, 6, 7, 8). Each becomes a proposal with `evidence` ids and a
verdict; the canary is the `key` that must fall within `watchDays`.

## 4. Chunks (disjoint files; each executor in its own workspace on `main@origin`)

| Chunk | Executor | Files (only these) | Lands |
| --- | --- | --- | --- |
| 1 **patterns** | Flash, fresh workspace | NEW `plugins/self-improve/src/patterns.ts`; `plugins/self-improve/src/contracts.ts` (`improve.patterns` query + Schemas); `plugins/self-improve/src/store.ts` (migration `002-session-patterns`, `putPattern`/`patterns`); `plugins/self-improve/src/plugin.ts` (impl + exposure entry + `improve.patterns` render spec, no new collectors); NEW `plugins/self-improve/test/patterns.test.ts`; `plugins/self-improve/package.json` only if a dep is added (it should not be) | first |
| 2 **proof + verdict** | Flash, after 1 | `plugins/self-improve/src/signals.ts` (`ruleProposalFor` gains `proof` per target; duplicate-rule detection helper); `plugins/self-improve/src/contracts.ts` (proposal `proof`, `evidence`, `deletes`, `verdict`, `ProposalRejected`); `plugins/self-improve/src/plugin.ts` (`apply` refuses without proof, writes in the loop workspace; `improve.verdict`); `plugins/self-improve/src/settings.ts` (`review.maxProposals`, `review.watchDays`, `minEvents`); `plugins/self-improve/test/self-improve.test.ts` + `test/harness.ts`; `plugins/self-improve/README.md`; `docs/catalog/self-improve.md` | second |
| 3 **triggers + budgets** | Flash, parallel with 2 (no shared file except `plugin.ts`, which the lead integrates) | NEW `.maocode/triggers/self-improve.json` (the four triggers, `enabled: false` until a human flips them); `packages/runtime/src/self-improve-builtin.ts` (description only, no config surface change); `.maocode/profiles/alex.json` (the `budgets` definition); `verification/src/features/main.ts` → `features.json` proof rows; `plugins/self-improve/features.json` | second |
| 4 **gate rules** | Flash, after 3 | NEW `tooling/self-improve/main.ts`, `tooling/self-improve/rules.ts`, `tooling/self-improve/fixtures/bad/*`, `tooling/self-improve/fixtures/good/*`, `tooling/self-improve/test/self-improve.test.ts`; `package.json` script `self-improve:check`; `tooling/land/gates.ts` (one gate line); `tooling/knip/caps.json` if a cap moves | third |
| 5 **the SKILL rewrite** | lead, after 4 | `.agents/skills/self-improve/SKILL.md`, `.agents/skills/self-improve/references/loop.md`; `AGENTS.md` skills index only if a skill is added (it is not) | last |
| 6 **inspiration log** | lead | `plans/15-inspiration.md` (the §2 rows, status-tagged), `VISION.md` §14.7 line, `plans/14-gap-audit.md` P-11 note | with 5 |

Do NOT touch: `apps/web/**` (another session), `plugins/instructions/**`, `plugins/memory/**` (chunk 2 only *calls*
`memory.note`), the credential patterns and `maxExcerpt` in `src/signals.ts` (security surface), `tooling/caps-ratchet`
unless chunk 4's proof names it, and `plans/*` except chunk 6's two rows.

## 5. Chunk 1, step by step (the first executor starts here)

1.1 `patterns.ts`, pure and framework-free (no IO, no Effect service):
```ts
export type PatternKind =
  | 'short-answer' | 'wrong-landing' | 'git-head-move' | 'budget-raise'
  | 'stale-expectation' | 'paused-goal' | 'failed-gate' | 'supervision' | 'rework'
export const gitHeadMoveOf = (command: string): boolean =>
  /(?:^|[;&|]\s*)(?:cd\s+\S+\s*&&\s*)?git\s+(?:-C\s+\S+\s+)?(?:reset|checkout|switch|cherry-pick|stash|rebase|commit)\b/.test(command)
export const shortAnswerOf = (turn: { stopReason: 'stop'|'max-steps'|'rejected'|'interrupted'; briefSteps: number; completedTodos: number; filesChanged: number }): boolean =>
  turn.stopReason === 'stop' && turn.briefSteps >= 3 && turn.completedTodos === 0 && turn.filesChanged <= 2
```
1.2 `store.ts`: migration `002-session-patterns` — table `self_improve_patterns(key, kind, thread, run_id, detail, at)` + index `(key, at)`; `putPattern` prunes with `maxEvents`.
1.3 `contracts.ts`: `improve.patterns` query `{ kind?, since?, limit? }` → `{ patterns: [{ key, kind, hits, threads, samples }] }`, samples through `Friction.excerptOf`.
1.4 `plugin.ts`: `contribute(improvePatterns).impl` over the tables; add the `exposeTools` render row (`PATTERNS` table) so `mao improve patterns` prints text, not JSON (the CLI test asserts the header).
1.5 `test/patterns.test.ts`: case table per pattern (positive / negative / tonight's one-off), redaction of a `sk-…` sample, `limit` clamp, a pruned event keeps its pattern.

Done: `pnpm exec vitest run plugins/self-improve` → 20 tests green (14 existing + 6); `mao improve patterns` on a scratch home prints the table.

## 6. Traps found while planning

1. `around`/`observe` never see admit denials (`OperationDenied`, `ApprovalRequired`) — `wrong-landing` cannot come from the kernel; read it from the skill's own signals (a `bash` string, a `tooling/land` history) or plan the kernel seam (plans/14 P-11) as its own chunk.
2. `collectors.queries` stays **off**; `improve.patterns` is a query and must not flip it.
3. `slowMs` 30 s on a machine at load 30–50 ranks noise as friction; the review must say "confounded (load)" rather than propose a speed-up from one sample.
4. `improve.apply` runs `fs.applyPatch` **as the caller**: an agent's call hits the approval guard, a person's does not — keep it, and do not "fix" it with a bypass.
5. `maxEvents` 5000 pruning can delete evidence a proposal cites: store `evidence` ids, never re-derive a sample later.
6. `node --run` forwards flags only after `--`; the new script is `node --run self-improve:check -- <files>`.
7. No `node:*` imports in `plugins/self-improve`; the tooling chunk already runs under `NodeServices`.

## 7. Open decisions for the user (blocking only chunk 3's `enabled` flags)

1. Does the nightly `si-nightly` run **rules only** (no model, free) until the user turns `review.enabled` on per profile, or does the loop get a cheap-model budget from day one (the proposal asks; the cost is about one 2k-token call per night)?
2. `si-after-failures` → `Invoke improve.review` unattended, or → `Wake` the lead's retro thread so one person reads it before anything is proposed?
3. Is the loop's own `budgets` definition wanted as a hard ceiling (`onExceed: pause`) or as an alert only?

## Lead decisions (2026-11-27)
1. A1: rules only first; a cheap-model nightly review comes after the rules prove useful.
2. A2: `si-after-failures` wakes the retro thread; nothing changes unattended.
3. A3: a hard budget ceiling that pauses the loop.
4. A4 (chunk 3, the ceiling, 2026-12-01): **DECIDED** the retro's model calls are charged to the self-improve plugin's own
   participant (`self-improve:retro`, kind `service`), never to the trigger that fired the review nor to the agent or
   person who asked, so one `usage.report groupBy: participant` number and one participant-scoped `budgets` definition
   bound the loop without either plugin knowing the other. The ceiling is per installation per UTC day
   (`review.dailyCeilingMicros`, off by default, which means no automatic retro at all: a trigger, automation or agent
   acting for a person never reaches the model, only a person's own `improve.review`). Past the ceiling the retro is
   skipped and the skip is recorded in `improve.review`'s `skipped` (`reason`, `spentMicros`, `ceilingMicros`,
   `resetsAt`) and in `warnings`; the free rules half still runs. Proof: `plugins/self-improve/test/self-improve.test.ts`
   (`retro ceiling`: charge attribution, the skip, and the no-ceiling case). Triggers (A1–A3) remain chunk 3's other
   half; both halves land in §8 below.

## 8. Chunk 3 progress (2026-11-29, worktree `d5-self-improve-c3`, base `main@origin` `cd953d96`)

Checked against the code first: chunk 3 was **not** started. `grep -rn "improve.retro"` found nothing; `plugins/self-improve/src/settings.ts`
had no `retro` block even though `review.minEvents` was already documented as "the trigger's threshold"; no `.maocode/triggers/`
existed at all, and `plugins/self-improve/features.json` had no row for a fire or a skip.

| Step | State | Where |
| --- | --- | --- |
| `improve.retro`: the one entry point a trigger invokes | **landed**: gate → review → ledger row | `plugins/self-improve/src/plugin.ts` |
| The gate: `retro.enabled` (off by default), `retro.cooldownMinutes` (60), `review.minEvents` (5) new events | **landed** | `src/settings.ts`, `src/plugin.ts` |
| The budget ceiling: `retro.budgetId`, read through `budgets.status`; fail closed when it cannot be read | **landed** | `src/plugin.ts` |
| A skip is recorded with its reason (`disabled`, `cooling-down`, `no-new-friction`, `budget`) | **landed**, `improve.retros` reads it | `src/store.ts` (migration `003-retros`) |
| Trigger definitions, `enabled: false` until a person flips them | **landed**: `si-after-failures` (`operation` on `improve.record`) and `si-nightly` (`cron 0 4 * * *`) | `.maocode/triggers/self-improve.json` |
| Scripted-model proof: the fire runs the retro, the ceiling stops it with the reason | **landed**: 4 tests | `plugins/self-improve/test/retro.test.ts` |
| `si-after-correction` and `si-after-land` | **deferred**: the correction collector exists but a theme-keyed dedup would fire once per repeated complaint; `si-after-land` needs a landing run kind to exist. Both listed in [plans/31-deferred.md](../31-deferred.md) | — |

Decisions this chunk had to make (not in §3, recorded here rather than silently):

1. **The retro is an operation, not a trigger-only path.** `improve.retro` is what the trigger's `Invoke` action names, so the
   gate is reachable and testable without a running supervisor, and `mao improve retro` (generated from the registry) runs the
   same code. It calls `improve.review` through the kernel, so the review keeps its own span and guards.
2. **The ceiling is read, not inferred.** `retro.budgetId` names a `@maocode/budgets` definition; the retro asks
   `budgets.status` for it and skips when a status has nothing left (`remaining <= 0` or `exhausted`) — a limit of 0 is a
   ceiling too. Budgets absent or unreadable fails **closed** with the reason recorded: an unbounded fire is worse than a
   skipped one. The plan's own definition (`scope: participant`, `self-improve:retro`) is what `.maocode/profiles/alex.json`
   will carry when a person turns the loop on; the plugin does not assume a definition exists.
3. **`review.minEvents` stays the one threshold.** §3 and the README already named it; the `retro` block holds only what was
   missing (`enabled`, `cooldownMinutes`, `budgetId`) instead of a second events knob.

**Resume here:** chunk 3 is done and proven; chunk 4 (`tooling/self-improve` gate rules, the `lint` proposal target) is next,
then chunk 5 (the skill rewrite) and chunk 6 (the inspiration log). Open follow-ups: the two deferred triggers above, and the
loop's own `budgets` definition in the `alex` profile once someone turns `retro.enabled` on.
