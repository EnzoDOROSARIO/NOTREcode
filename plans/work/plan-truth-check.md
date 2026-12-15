# Plan-truth check: flag plan rows that say "not started" while main already has the work

Lead and owner, 2026-12-06: plans drift behind main. The blind council found VISION 1.30 marked ○ while the web regions
already replaced and reordered ([extensibility-gaps §1](extensibility-gaps.md) row 2), and slices stay `open` after a
helper landed them under another name. A reader (owner, lead, helper) then plans work that exists. Status tags as in
[plans/README.md](../README.md).

## 1. What the check reads

1. Every table row in `plans/work/*.md` and `VISION.md` whose status cell is `open`, `○`, "not started" or "nothing
   built", and every "Resume here: nothing built" line.
2. The row's backticked names, split into:
   1. **operation ids** (`themes.export`, `profiles.diff`): present when `packages/sdk/src/generated/operations.ts`
      (or `notre ops list --json` on a bundle) lists them;
   2. **new files the row says it creates** (the "Fails first" test path, a file named after "new"): present when the
      file exists on `main@origin`;
   3. **change ids** (`zzmwyluu`): present when `jj log -r '<id> & ::main@origin'` finds them.
3. Files a row only modifies (`apps/web/src/web/theme.ts`) are ignored: they exist before and after.

## 2. What it reports

One line per suspect row: plan, row id, the name that exists, where (`file`, op id or revision), and the suggestion
("mark ◐/landed or say what is still missing"). Warnings only: a test file can exist because another slice created it,
so a person decides. The output is a list for the lead's morning pass, not a gate.

## 3. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| PT1 | A report, never a failing gate: false positives (a shared test file, an op id reused) must not block a landing. | `PREFERRED` |
| PT2 | Lives in `tooling/plan-truth/` with a unit test over a fixture plan (a row naming an existing op is flagged; a row naming only a modified file is not; a landed change id is flagged), Effect `FileSystem`, no `node:*` imports. | `PREFERRED` |
| PT3 | Runs in `node --run verify:periodic` and on demand (`node --run plans:truth`, built); the `work-recap` skill reads its output before reporting "not started". | `CANDIDATE` |
| PT4 | Rewriting plan rows automatically | `REJECTED`: a row's status is a person's claim (golden rule 19: unknown is not absent) |

## 4. Slices

| Slice | What | Fails first | State |
| ----- | ---- | ----------- | ----- |
| PT-a | Parser over plan tables and VISION `○` lines; op-id (from the SDK's exposed table) and test-file detection; `node --run plans:truth` prints the warnings, exit 0 | `tooling/plan-truth/test/plan-truth.test.ts`: the fixture's three cases | landed (2026-12-06); "Resume here" lines and non-exposed op ids not read |
| PT-b | Change-id detection through `jj log` | same test, a fixture repository with one landed revision | open |
| PT-c | `verify:periodic` hook and work-recap mention | — (wiring) | open |

Resume here: PT-a landed as `node --run plans:truth` (32 warnings on main at landing); PT-b (change ids) and PT-c (periodic hook, work-recap) are next.
