# dogfood R27: maocode's agent sweeps `plugins/memory`'s dead code (2026-11-30)

A dogfood session on the Mistral Vibe runtime in this worktree (`gr27-dogfood-knip-memory`): the knip sweep below was
handed to maocode's own agent, the supervisor committed only what the agent produced and recorded where the harness got
in the way. The point was the comparison with the executor orders R1–R5: the same recipe, an agent instead of a person.

**Task (verbatim, from the order, the recipe pasted whole).** *Knip sweep:* `node_modules/.bin/knip --reporter json
--no-progress --no-exit-code --no-config-hints --include-entry-exports --workspace plugins/memory` lists the slice; per
finding drop the `export` (or the whole symbol when `ast-outline grep <Name> packages plugins apps tooling
--kind call,ref,import` finds no user), drop barrel re-exports and `package.json` `exports` subpaths nobody imports; a
plugin's own test imports from `../src/<file>.ts`, never through the barrel — rewrite the import rather than keep an
export; first lower the slice's caps to 0 and show `node --run lint:unused` red. Scope: `plugins/memory/src/**` minus
`plugins/memory/src/tui/**` and `plugins/memory/package.json`; one commit per step; `tooling/knip/caps.json` reverted
after the red run.

**How it ran.** Scratch home (`MAOCODE_HOME=/tmp/r27-home`), `mao plugins enable agent-runtimes` for the five external
runtimes, then one headless turn:

```text
node apps/cli/src/main.ts -p "$(cat /tmp/r27/task.md)" --agent vibe --yes \
  --permission-mode full-access --output-format json
```

**What landed** (the agent's two commits, unedited):

```text
418257aa refactor(memory): the barrel exports only what a consumer imports
e3bcb937 refactor(memory): keep the redaction literal floor module-private
```

`plugins/memory/src/index.ts` now re-exports only `memoryList` (read from the package root by
`plugins/self-improve/test/self-improve.test.ts:4`) plus `memoryPlugin`/`MemoryOptions` (`packages/sdk`,
`packages/capability-builtins`, `plugins/agent-loop/test/harness.ts:4`); the 14 contract re-exports nothing imports from
the barrel were deleted, and every consumer reaches `@maocode/memory/contracts` instead. `redaction.ts:33` dropped the
`export` on `minRedactionLiteralLength` — only `redactText`, in the same module, reads it. `plugins/memory/package.json`
was correctly left alone: all five `exports` subpaths have an importer.

**Red first**, the agent's own caps-to-0 run on unchanged code (`"plugins/memory exports": 0`, then
`node --run lint:unused`), kept verbatim:

```text
over cap: plugins/memory exports 15 > 0
  plugins/memory/src/index.ts:2 unused exports Digest
  plugins/memory/src/index.ts:3 unused exports MemoryNoteNotFound
  plugins/memory/src/index.ts:4 unused exports MemoryStorageFailure
  plugins/memory/src/index.ts:5 unused exports memoryDigest
  plugins/memory/src/index.ts:6 unused exports memoryForget
  plugins/memory/src/index.ts:8 unused exports memoryNote
  plugins/memory/src/index.ts:9 unused exports memorySearch
  plugins/memory/src/index.ts:10 unused exports Note
  plugins/memory/src/index.ts:11 unused exports NoteKind
  plugins/memory/src/index.ts:12 unused exports noteKinds
  plugins/memory/src/index.ts:13 unused exports NoteScope
  plugins/memory/src/index.ts:14 unused exports noteScopes
  plugins/memory/src/index.ts:15 unused exports operations
  plugins/memory/src/index.ts:16 unused exports SearchHit
  plugins/memory/src/redaction.ts:33 unused exports minRedactionLiteralLength
[05:38:55.948] ERROR (#1): KnipGateFailed: 1 workspace issue kind(s) above their knip cap.
    at KnipGate.<anonymous> (file:///home/astahmer/wt/gr27-dogfood-knip-memory/tooling/knip/gate.ts:66:19)
```

That listing matches the supervisor's own read of the slice before the run (same 14 names and lines plus
`redaction.ts:33`), and the message shape matches `tooling/knip/gate.ts:63,68`. `tooling/knip/caps.json` was reverted;
it is unmodified in the tree.

**Session numbers** (from `mao runs show 5a7b881f` and `mao usage`, not estimated): 36 tool calls, 173 s inside the run
(2 m 57 s wall clock including the CLI boot), 1,017,593 input tokens of which 983,552 cached, 12,582 output tokens,
cost 0 (subscription). The model is the runtime's default, `deepseek-v4-1-flash-1017`
(`plugins/agent-runtimes/src/protocol-vibe.ts:17`), and **no command in maocode names it** — see friction 4.

**Checks** (supervisor, on the landed tree): `pnpm exec vitest run plugins/memory/test tooling/knip/test/knip.test.ts` →
6 files, 33 passed. `node --run typecheck` → affected graph current (77 of 172 packages). `node --run lint` → 0 errors,
921 warnings within caps, no cycles, `knip: 478 unused … all within caps` (was 493). `node --run fmt:check` → 3944 files
formatted. `node --run regen -- --check` → every generated file current. `node --run features:check` → exit 0, the same
uncovered `workspace-jj`/`members`/`team` rows and the same three `memory/*` web-evidence rows as `main@origin`; none new.

**Verified:** `pnpm exec vitest run plugins/memory/test tooling/knip/test/knip.test.ts` → 33 passed;
`node_modules/.bin/knip --include-entry-exports` on the repo → no `plugins/memory` finding.
**Unverified:** the caps file is not lowered (friction 3), so the gate cannot yet prove the deletions stay; the
`plugins/memory` web-evidence rows `features:check` reports are untouched and pre-existing.

| #  | Friction                                                                                                                                                                                                                                                                                                                    | Severity | Evidence                                                                                                         | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                  |
| -- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | **The recipe's own command invents a finding.** `knip --workspace plugins/memory` narrows the module graph, so it reports `types MemoryOptions` at `index.ts:2:29` — a type `plugins/agent-loop/test/harness.ts:4` imports from the package root, and the repo-wide gate does not flag it. An executor following the recipe literally deletes a live export and breaks `@maocode/agent-loop`'s typecheck. The agent caught it; the recipe never warns. | High     | `knip --workspace plugins/memory` after the change still reports `types MemoryOptions`; `node --run lint:unused` reports 478 with no `plugins/memory` finding; `plugins/agent-loop/test/harness.ts:4` | Name the repo-wide run as the source of truth — `node --run lint:unused` (or `knip --include-entry-exports` without `--workspace`) and read its `plugins/memory` lines — and say that `--workspace <dir>` only lists a slice whose cross-project importers are invisible. Seam: the knip recipe text.      |
| 2  | **The caps-to-0 red is outside the order's `Own`.** The recipe says "first lower the slice's caps to 0 and show red", but `tooling/knip/caps.json` belongs to the lead, so the agent had to edit and revert a file it was told not to touch. A red proves the deletions only while a file the executor may not keep changed is edited.                                  | Medium   | this order's `Own:` list; `tooling/knip/caps.json:68`                                                              | Give the caps file to the red step in the order (`Own:` gains `tooling/knip/caps.json`, the cap goes to 0 and stays), or make the red step a read-only command on the base revision. Seam: the knip recipe and the order template.                                                                          |
| 3  | **The allowance stays at 15 for 1 real export.** After the deletions `plugins/memory exports` counts 1 and the cap is still 15, so a regression of the exact kind the gate exists for would pass. `node --run lint` says `7 cap(s) can go down`; the agent could not take this one.                                                                                       | Medium   | `tooling/knip/caps.json:68`; `knip: 478 unused … all within caps` in `node --run lint`                             | One commit that runs `node tooling/knip/main.ts --write` for this workspace after the deletions, owned by whoever may write caps. Seam: the land protocol's sweep, which should name the workspaces a batch touched.                                                                                          |
| 4  | **No number in the `-p` result describes the session.** `{"num_turns":1,…}` for a 36-tool-call, 3-minute turn; `toolCalls: 36` exists only in `mao runs show <runId>`, and no field anywhere carries the model (`mao usage` groups by `agent:vibe`). "Record model/time/tokens as the runtime reports them" has no model to record.                                   | Low      | `apps/cli/src/commands/headless.ts:1-40` (result fields), `mao runs show` output, `plugins/agent-runtimes/src/protocol-vibe.ts:17` | Add `toolCalls` (already in the run's output) and the model (the runtime option, or the protocol's `defaultModel`) to the `-p` result, and let `usageReport` carry a model per call for external runs. Seam: the headless result shape and the usage ledger.                                              |
| 5  | **An external turn is silent while it works.** `-p` prints one JSON object at the end: nothing for three minutes, no log path, no timeout. `--verbose` promises the run's own trace but for an external runtime the answer only lands as a thread message. The supervisor polled a file.                                                                                  | Low      | this session's `result.json` (written once); `apps/cli/src/commands/headless.ts` external branch                     | Forward the runtime's own streaming lines under `--verbose` (`vibe -p --output streaming` already emits them), or put the run's `logPath` in the result so a caller has something to tail. Seam: `headless.ts` external branch and `protocols.ts`.                                                          |
| 6  | **A fleet worktree contradicts the repo's own rule.** `AGENTS.md` says "use `jj`, not `git`", the order wants `git push`, and the agent had to be told in the brief which one applies — otherwise its first act is a `jj` command in a plain git worktree.                                                                                                                  | Low      | this report's brief, `AGENTS.md`; the two commits are git                                             | The brief (or the fleet worktree recipe) opens with "this worktree is git", one line, and the order template carries it. Seam: the dogfood/fleet order template.                                                                                                                                          |
| 7  | **The dogfood recipe's cited brief does not exist.** `.tmp/briefs/e/dogfood-e5.md` is absent from a fresh worktree, so the session rules came from the order again (third sighting after [dogfood-k23](dogfood-k23.md) #7 and [dogfood-p26](dogfood-p26.md) #5).                                                                                                           | Low      | `ls .tmp/briefs/e/` → no such directory                                                                          | Ship the rules inside the order, or point at a path that exists in a fresh workspace. Seam: the order template.                                                                                                                                                                                              |
| 8  | **The commits carry a person's identity.** Both revisions are authored as the human's name and address, so a reviewer cannot tell which revisions an agent produced — the report is the only record.                                                                                                                                                                      | Low      | `git log --format='%an <%ae>'` on `418257aa`, `e3bcb937`                                                       | Keep it, and make the protocol say it: the dogfood report is the attribution record. A `mao` commit trailer was rejected by `AGENTS.md` ("no agent handles"), so the report is the seam.                                                                                                                     |

**What the agent got right without help.** It found the barrel rule unaided (`memoryList` stays because
`plugins/self-improve`'s test reads it from the root, `MemoryOptions` because the agent-loop harness does), it left
`package.json` alone and said why, it wrote commit bodies that carry the red instead of a summary, and it reported the
friction-1 false positive rather than silencing it. The deletions are exactly the two a person would make.

**Fit.** The task suited the agent: the seam was one barrel and one const, the red was a gate message with file and
line, and 36 tool calls covered discovery, the red run, two commits and three verification commands in under three
minutes. The friction is in the recipe: its `--workspace` command overreports, its caps step sits in a file the executor
may not keep, and the run's numbers are only half-reported.
