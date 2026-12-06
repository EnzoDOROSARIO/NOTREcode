# Dogfood: the web-ux lead's helpers as maocode threads, one at a time beside DSH

Lead and owner, 2026-12-06: the web-ux lead runs its helpers (r38 … r42) as DSH subagents in their own jj workspaces.
Run them as maocode threads instead, one helper at a time, while DSH keeps the lead, so every friction lands in
maocode's own plans. The earlier attempt to drive the overnight executor fleet with maocode (`xutowtswlomr`,
`plans/work/dogfood-mao-fleet-2026-12-01.md` before the 2026-12-04 plan cleanup `lvlsqxzuvqyp`; read it with
`jj file show -r xutowtswlomr plans/work/dogfood-mao-fleet-2026-12-01.md`) landed one order end to end and failed on
remote turns killed after 2 minutes and a cold 130 MB sync. This plan is the local, single-helper version: no fleet, no
worker, the same repository. Status tags as in [plans/README.md](../README.md).

Status: `DECIDED` (lead for the owner, 2026-12-06): the fleet moves onto maocode one helper at a time beside DSH,
starting with the web-ux lead's helpers.

## 1. The run

1. A scratch `MAOCODE_HOME` (golden rule 18), `mao serve --port 0`, the CLI built with
   `node apps/cli/build.ts --no-binaries` (the bundled path, AGENTS.md toolchain rule 10).
2. One helper brief at a time (`thread-410c9f/.tmp/owner-ux-2026-12-02/briefs/*.md`), the same rules file, its own jj
   workspace on `main@origin` through `workspace-jj`.
3. The model through an official CLI account (golden rule 7): Opus through Claude, Sol through Codex.
4. The DSH lead reads the thread's result and lands it exactly as a DSH helper's.

## 2. What is missing for that (⚠ = not checked, by name only)

| # | Need | DSH today | maocode today | ✓/⚠ |
| - | ---- | --------- | ------------- | --- |
| 1 | Start a helper with a self-contained brief in a fresh workspace | `subagent` + a jj workspace the lead makes | `threads.create` with a folder (`plugins/threads/src/contracts.ts:442` checks it); `plugins/workspace-jj` exists; one call doing both | ✓ ops / ⚠ one call |
| 2 | The helper's final answer delivered back to the lead's session | completion notice to the parent | `agents.send`, `delegation.activity`, `threads.tree` exist; no bridge into a DSH session | ⚠ |
| 3 | Steer a running helper | `send_message` | `threads` queue/steer through the composer and `agents.send` | ⚠ |
| 4 | See which helpers are live before cleaning a workspace (plan-and-delegate §10) | `list_agents` | `threads.list` with run state | ⚠ |
| 5 | Run long without a 2-minute kill | DSH turn limits | the fleet run's 2-minute remote kill (`xutowtswlomr`); local runs unknown | ⚠ |
| 6 | Remote test offload (`remote-test.sh` on cachyos) | bash tool | the agent's shell tool, same script | ⚠ |
| 7 | Same permission rules (danger-full-access in the workspace, no push) | session policy | approvals and policies plugins | ⚠ |
| 8 | Cost and quota visible to the lead | DSH usage | budgets and usage panels | ⚠ |

## 3. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| DF1 | One helper at a time, beside DSH, on a scratch home; the lead stays in DSH until rows 1–4 work. | `DECIDED` (lead for the owner, 2026-12-06) |
| DF2 | Each friction becomes a row here with the failing command, then a slice in the plan that owns the feature. | `DECIDED` (lead for the owner, 2026-12-06) |
| DF3 | A DSH ↔ maocode result bridge (row 2) through `dsh-compat` or MCP rather than a new channel. | `CANDIDATE` |

## 4. Slices

| Slice | What | Fails first | State |
| ----- | ---- | ----------- | ----- |
| DF-a | Run one small docs helper (a brief like this round's r42) as a maocode thread; write every friction into §2 | — (a dogfood pass) | open |
| DF-b | Close rows 1 and 4 (workspace + thread in one call, live-helper listing) | a CLI recording of `mao threads create --workspace` and `mao threads list --running` | open |
| DF-c | Row 2's result bridge | a DSH session receives the thread's final answer | open |

Resume here (2026-12-06): decided, nothing run; DF-a first, with the next docs-only helper brief. Owner: the web-ux
lead.
