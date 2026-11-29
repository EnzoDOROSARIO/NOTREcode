> Status (2026-11-29): **In progress**. Chunks A-D land first, then tests (E) and the generated surface (F).

# Plan: best-of-N in parallel workspaces (tracker G20, "same task, N agents, pick one")

## Goal

One task, N attempts: each attempt gets its own thread, its own JJ workspace branched from the same base, and its
own model/agent. The harness gathers comparable evidence per attempt (diffstat, check verdicts, cost, tokens) and
names the best-ranked one; a person decides. Nothing about this feature merges, lands, or deletes on its own.

Root cause of the gap: `agent.delegate` (`plugins/delegation/src/plugin.ts`) fans out threads and, with
`workspace: "isolated"`, workspaces — but it has no notion of "same task, comparable attempts": no shared batch, no
base pinning, no recorded candidate list, no evidence read, and its children all run the delegating agent's model.
`workspaces.remove` already refuses a workspace holding unintegrated changes (`WorkspaceHasChanges`,
`plugins/workspace-jj/src/workspaces.ts`), which is the rule the discard must reuse instead of reimplementing.

## Contract

Fan-out (`bestof.start`, mutation):
- One batch record per call: the task, the coordinator thread, the project, the pinned `base`.
- N candidates, each = one child thread + one `workspaces.create { thread, project, base }` + one `agent.run`.
  Default 2, bounded by `maxCandidates` (default 4, hard cap 8); one open batch per coordinator thread.
- Each candidate may name its own `agent` and `model`, so N is really N attempts, not N copies.
- Spawning is staggered by `staggerMillis` (default 250) so N cold model calls do not stampede one prompt cache;
  the first candidate starts at once.
- The whole batch is cancellable (`bestof.cancel`): every candidate run is cancelled through `runs.cancel`, the
  batch is marked cancelled, and no run or workspace is left running behind it.

What each candidate records (in `bestof_batches` / `bestof_candidates`): index, label, thread id, run id, agent,
model, workspace path, base, outcome. At read time (`bestof.compare`) each candidate is described by:
- diffstat: files changed, lines added/removed, peeled from `workspaces.diff` (a `truncated` patch says so);
- checks: `checks.done` for that candidate's thread — done, freshness, reason — or `null` without the plugin;
- cost: `usage.report { groupBy: 'thread', thread }` — `costMicros`, input/output/cached tokens, calls, estimated
  share — or `null` without the plugin;
- run state and reason from `runs.get`.

Winner selection: a person decides. `bestof.compare` returns a deterministic ranking with the evidence behind it
(checks done > run completed > smaller diff > lower cost > earlier index), a `recommended` index and one `why` line
per ordering step. It never integrates, merges, pushes or removes anything.

Discard (`bestof.discard`, mutation with `confirm: true`): removes the workspaces of every candidate not named in
`keep`, by calling `workspaces.remove` **without** `force`. A workspace holding a change nothing else keeps is
refused, per candidate, with the plugin's own hint; `force: true` is the explicit opt-out and is never implied.
Threads and runs stay (history is evidence); only the workspace directory and its record go.

## Chunks (disjoint files)

1. A — `plans/work/best-of-n.md`, `plugins/best-of/{package.json,src/contracts.ts,src/diffstat.ts}`: the Schemas
   (one object argument per operation), the error types, the config Schema, and a pure patch→diffstat helper.
2. B — `plugins/best-of/src/plugin.ts` (start/cancel + the `bestof_*` tables) and `plugins/best-of/src/index.ts`.
3. C — `plugins/best-of/src/compare.ts` (evidence + ranking), `plugins/best-of/src/exposures.ts`
   (`exposeTools`, so the same operations are agent tools, MCP tools, `mao best-of …` commands and palette actions),
   wired from `plugin.ts`.
4. D — `packages/runtime/src/best-of-builtin.ts`, `packages/runtime/src/builtins.ts`,
   `packages/runtime/distribution.json`: the entry, off by default (a batch spends tokens and machine time).
5. E — `plugins/best-of/test/{harness.ts,best-of.test.ts}`: N=2 with the scripted model produce comparable
   evidence; discard refuses a workspace holding an unkept change; a cancelled batch leaves no run behind.
6. F — `node --run regen` output (`docs/reference/*`, `apps/cli/src/exposed/builtin-operations.gen.ts`,
   `packages/sdk/src/generated/operations.ts`, `packages/runtime/src/plugin-loaders.gen.ts`) and the plugin README.

## Tests (E)

1. Two candidates, scripted model, real JJ project: same base, two distinct workspaces, two completed runs, and
   `bestof.compare` returns two rows with diffstat/checks/cost fields present and a `recommended` index. The
   candidate whose workspace holds a file carries a non-zero diffstat while the clean one stays at zero files.
2. `bestof.discard { keep: [0] }` refuses the loser that holds an unkept change (`WorkspaceHasChanges` mapped to a
   per-candidate refusal, workspace directory still on disk) and removes the clean loser.
3. `bestof.cancel` on a running batch: every candidate run ends `cancelled`, and `bestof.compare` still reads the
   batch (evidence frozen, nothing driving it).
4. `diffstat` helper: multi-file patch counts, binary/no-newline edges, truncated patch reports `truncated`.

## Gates

`node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`, and
`pnpm exec vitest run plugins/best-of/test` — focused only, never the full suite.

## Open

1. A one-shot `mao best-of start` exits before its attempts finish, because `agent.run` drives the turn in-process.
   The batch records the attempts and `bestof.compare` shows them as `unknown`; the supported hosts are an agent
   turn, `mao serve`, or `--remote` against a served runtime. Worth a follow-up: a `bestof.start` variant that hands
   the fan-out to a durable run of its own kind, so a one-shot CLI can start it and walk away.
2. A batch started from a served runtime with `--remote` needs its operations in `server.expose`; without them the
   transport refuses `bestof.start` with the config line to add (the refusal names it).

## Do not touch

`plugins/delegation/**` (its own contract stays as is; best-of reads threads/runs/workspaces through the kernel),
`plugins/workspace-jj/**`, `plugins/runs/**`, `plugins/project-checks/**`, `plugins/observability/**`,
`packages/kernel/**`. Other sessions' worktrees are never written.
