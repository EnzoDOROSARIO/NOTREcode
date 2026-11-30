# dogfood R29: one unreadable skill folder hid every skill (2026-11-30)

A dogfood session in this worktree: the order below was carried out by maocode's agent on the Mistral Vibe runtime, with
the supervisor landing only what the agent produced and recording where the harness got in the way. This file is the
report; the same summary is in `~/notes-gr29-dogfood-skills.md`.

**Task (verbatim, from `plans/work/quality-p-tui.md` finding 4).** On a host where one entry under `~/.claude/skills`
cannot be read, `/skills` shows `Skills · 0` with `! OperationFailed → Check the folders…`, and `mao skills importable`
fails whole with `BadResource: FileSystem.access (…/skills/synced/…)`. The agent finds the importable scan, reproduces it
with a scratch home holding one unreadable entry, and makes the scan skip that entry with one named note in the result
while listing the readable skills.

**What landed.**

1. `plugins/skills/test/importable-unreadable.test.ts` (new) — one readable Claude skill, one `chmod 000` entry beside
   it, one readable Codex skill. The test asserts the listing carries `claude/locked:invalid` with a `reason` saying the
   folder could not be read, its `path` naming the folder, `files: []`, and that `claude/release` and
   `codex/checklist` are still listed.
2. `plugins/skills/src/harness-skills.ts` — `unreadableSkill` builds that note (`status: 'invalid'`, empty description and
   files, the folder as `path`), and `list` wraps each entry's read with
   `Effect.catchTag('PlatformError', …)`. A single unreachable entry is now a note in the listing instead of a failure for
   the whole call; the contract (`ImportableSkill`, an array) is unchanged.
3. `plans/work/README.md` — the row for this file (the order's `Own:` omits it, finding 6).

**Red first, on unchanged code** — the whole call failed, exactly as the task describes:

```text
$ pnpm exec vitest run plugins/skills/test/importable-unreadable.test.ts
 × lists the readable skills and one note naming the folder it could not read
   SkillsStorageFailure: the skill folders of the other harnesses could not be read:
   PermissionDenied: FileSystem.access (…/harness/.claude/skills/locked/SKILL.md)
     at plugins/skills/src/harness-skills.ts:190:13
 Test Files  1 failed (1)   Tests  1 failed (1)
```

**Green** (the same file, then the whole plugin's tests, so the untouched contract is proven still decodable):

```text
$ pnpm exec vitest run plugins/skills/test
 ✓ importable-unreadable.test.ts (1 test)  20ms
 ✓ import.test.ts (3 tests)  62ms
 ✓ skills.test.ts (3 tests)  1380ms
 Test Files  3 passed (3)   Tests  7 passed (7)
```

**Gates** (all run in this worktree, none red): `node --run typecheck` (44 of 172 packages affected, no error),
`node --run lint` (0 errors, 921 warnings within caps; knip 493 within caps), `node --run regen -- --check` (every
generated file current), `node --run features:check` (only the pre-existing uncovered rows), `node --run fmt:check`.

**Measured loop.** Red `05:35:45`, green `05:35:59`, gates closed `05:36:5x` — about one minute of work once the scan was
found. `grep -rn importable plugins/skills/src` named the file on the first try; the reproduction (a `chmod 000` folder
with a `SKILL.md` in it) took one attempt.

**Findings.**

| # | Friction                                                                                                                                                                                                                                                                                                       | Severity | Evidence                                                                                                       | Cheapest fix / seam                                                                                                                                                                                                                                              |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A note and an unreadable-but-copyable refusal carry the same `status: 'invalid'`: no consumer can tell "this folder cannot be read at all" from "its files cannot be copied", so callers must parse the `reason` string                                                                                        | Medium   | `plugins/skills/src/contracts.ts:141` (`ImportableSkill`), the new `unreadableSkill` in `harness-skills.ts`      | Add `skipped: Schema.optionalKey(Schema.Boolean)` (or return `{ skills, skipped }`), which the order's seam allows pre-release; `Own:` names only the scan file, so it was left for the lead. Seam: the operation's output Schema.                                  |
| 2 | `skills.import` with `mode: link` accepts that note: it symlinks the unreadable folder into `<home>/skills` and only then fails ("was linked but cannot be read back"), leaving the link behind                                                                                                                    | Medium   | `plugins/skills/src/plugin.ts:222` (`linkImported`), reached from `importSkills` at `:257`                      | Refuse before `fs.symlink` when the entry is a note — needs finding 1's flag to tell it apart, hence reported rather than fixed here.                                                                                                                             |
| 3 | The same class of bug is already swallowed elsewhere in `list`: an unreadable harness root or `synced/<uuid>` group is dropped through `readDirectory(...).pipe(Effect.orElseSucceed(() => []))`, so those rows vanish with no note; only an entry inside a readable folder killed the call              | Medium   | `plugins/skills/src/harness-skills.ts:163` and `:167`                                                          | Give the group read the same note treatment (`unreadableSkill` with the group path). Seam: the same function, once finding 1 gives a note its own shape.                                                                                                          |
| 4 | `/skills` still shows nothing when any other `also` operation fails: the screen's second load is one call, so one failure replaces the whole frame with the error banner                                                                                                                                    | Medium   | `plugins/skills/src/tui/skills.ts:105` (`also: { operation: 'skills.importable' }`)                             | Make a screen runner render a failed `also` as one detail row (`! <operation>: <hint>`) instead of failing the screen. Seam: the TUI `ScreenSpec` runner in `apps/tui`, which no R order owns.                                                                    |
| 5 | The reproduction is uid-dependent: `chmod 000` proves nothing under a root CI or container, where this test would flip to an assertion failure instead of passing                                                                                                                                | Low      | the new test's `chmod`; the same assumption in `packages/runtime/test/trust-file-watch.test.ts:118`             | Use a self-referential symlink (ELOOP: unreadable for every uid) or skip with a reason when `getuid() === 0`. A symlink-loop case in this file proves the same path.                                                                                              |
| 6 | The brief the order cites, `.tmp/briefs/e/dogfood-e5.md`, is not in an executor worktree (U30 finding 5, V28 finding 8, unchanged), so the session rules came from the order's own text                                                                                                                        | Low      | `cat .tmp/briefs/e/dogfood-e5.md` → no such file                                                               | Ship the rules in the order, or point at a path a fresh workspace has.                                                                                                                                                                                            |
| 7 | The order's `Own:` list forbids `plans/work/README.md` while the same order's rules require a row there for every new `plans/work` file (U30 finding 6, V28 finding 9, unchanged); this file's row was added anyway, as that precedent did                                                                     | Low      | this order's `Own:` against its rule 4                                                                          | Name `plans/work/README.md` in `Own:` for every dogfood order.                                                                                                                                                                                                   |

**Fit.** The seam the order named held: no new operation, setting or key, and the contract stayed an array — the note is
an existing `invalid` row with its `path` and `reason` filled in, so the TUI and the generated CLI show it without a line
of code changing in either. The cost sat where the Schema is thinnest: an `invalid` row now means two different things
(finding 1), which is what makes finding 2 a real footgun rather than a cosmetic one.
