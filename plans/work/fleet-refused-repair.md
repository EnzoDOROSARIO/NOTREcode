# Refused landing → one consented repair round

Status: **one chunk landed** (`tooling/fleet-lead/repair-preview.ts`), the rest **deferred**. Batch R9, order RR23.
Base `main@origin` 2026-12-01. Ledger rows live in [31-deferred](../31-deferred.md) and the queue decisions in
[03-harness](../03-harness.md).

## Problem

The queue refuses a landing when the required checks fail on the rebased tree. The entry settles `refused` with the
failing check ids and the receipt; the thread keeps the workspace and the review that allowed it. A person then has two
bad options: retype the fix by hand, or enqueue again and wait for the same red gate.

The pilot asks one narrower question: after a refused landing, can the product produce a reviewed plan for **one**
automatic repair round, approved by the owner, on the plans engine that already exists?

## What landed

`node tooling/fleet-lead/repair-preview.ts <reviewed-input.json>` — read-only, one file in, one line out.

Input: the reviewed hand-back R22 allowed (`key`, `thread`, `landing`, `tip`, `own`, `reviewedBy`, `verdict: allowed`),
the actual `integrations.list` row, the actual `checks.get` receipt and the current `workspaces.revision`, plus the
caller-reviewed `budgetMicros` and the reviewer's own `usedKeys`. The three product projections are decoded with the
plugins' own Schemas, read through relative source imports: a field a plugin adds is a field this tool decodes.

Output: `{ version, key: "repair:<entryId>", entryId, receiptId, threadId, tip, plan }`, where `plan` is a
`PlanDefinition` for that thread:

| Step            | Condition                                                      | Bound                                                          |
| --------------- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| `approve-repair` | `Approval`, `reason: "money"`, no `by` (the plan's owner only) | the note names the exact entry, receipt and reviewed tip       |
| `repair-once`    | `Checks` with no `checks` list (every required check)           | `do` names the reviewed Own paths and the receipt; `maxRounds: 1` |

No `onFail`, no `after`, no `onComplete`, no declared `run` action: the plan's only possible effect is one agent turn in
its own thread, judged by the checks that refused the landing — red or green, the round is spent.

Refusals (exit 4, each with a recovery hint): the entry did not settle `refused`; it left conflicts or parked outside
its gates (a conflicted rebase or a failed push is not a software defect); the row, thread, landing, requester, receipt
or revision is not the reviewed one; the receipt passed or names no failed required check among the entry's failed ids;
the receipt ran on another revision; the workspace moved off the reviewed tip; the key was already used; the reviewed
Own list does not fit one instruction. Exit 3 is an input that is not a repair request at all, exit 1 a bug in the tool.

## What the checks are, and what they are not

- Every refusal and the emitted plan are proven by `tooling/fleet-lead/test/repair-preview.system.test.ts` against a
  real scratch kernel: `plans.start` on the tool's own output, a denied agent approval, zero messages and zero model
  calls before the owner approves, then exactly one counted turn and one check receipt, then a park — no second round,
  no integration entry, no landing run.
- What a check printed is report data. The fixture's check output carries an injection line, and the test proves it
  reaches neither the printed proposal nor the instruction the round posts.
- The tool itself is read-only: the test runs it on a scratch `MAOCODE_HOME` and asserts the directory is still empty.

## Deferred, on purpose

1. **Automatic ingestion of refusals** (a listener that proposes on every refused entry). It needs a durable repair
   claim and live state reconciliation before dispatch; a listener on the queue's notification is not state authority.
2. **Durable cross-plan dedupe.** The key is stable per entry; the ledger is the reviewer's (`usedKeys`). The pilot
   keeps one open plan per thread and the reviewer refuses a key it already applied.
3. **Automatic extension past the one round.** The plan parks on `plan.extend` like any other step; a person decides.
4. **Auto-enqueue after a green repair.** Landing stays `integrations.enqueue`, taken by a person.
5. **Quarantine from one green retry.** A single pass after a repair is not evidence of a flake.
6. **A second lander or a second router.** The repair runs on the existing plans engine, the landing on the existing
   queue; nothing here replaces either.

## Evidence

- Red (before the tool existed): `pnpm exec vitest run tooling/fleet-lead/test/repair-preview.system.test.ts` →
  `Cannot find module '../repair-preview.ts'`, 0 tests, 4.13 s.
- Green: same path → 4 tests passed, 14.65 s. `plugins/plans/test/plans.test.ts` unchanged and green.
