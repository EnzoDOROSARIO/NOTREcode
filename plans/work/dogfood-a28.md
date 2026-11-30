# dogfood A28: maocode's agent builds the TUI `/people` screen (2026-11-30)

A dogfood session in this worktree: the order below was carried out by an agent on the Mistral Vibe runtime, from the TUI
recipe as the order states it, with the supervisor landing only what the agent produced and recording where the harness
got in the way. This file is the report; the same summary is in `~/notes-ga28-dogfood-people.md`.

**Task (verbatim).** The TUI recipe for `plugins/participants`: everyone this installation knows (`participants.list`:
name, kind, nickname, where seen), Enter reads one (`participants.get`), `n` sets a nickname through a one-line field
(`participants.nickname`).

**What landed.**

1. `plugins/participants/src/tui/people.ts` (new) — the `ScreenSpec`: `id: 'people'`, `slash: 'people'`, one load
   (`participants.list`), two actions. One row per identity, sorted by the name the caller reads (then the id, so two
   identities sharing a name keep a stable order): `● Alex` with
   `human · seen here · no nickname · set here` — the kind, where it was seen, the caller's nickname and where the name
   it shows came from, in that order, because the row truncates from the right at 80 columns. Enter (`participants.get`)
   shows the profile spelled out: the name, the id and where it lives, the nickname beside the profile's own default
   name, then initials, color and avatar type. `n` (`participants.nickname`, `after: 'form'`) opens the operation's own
   one-line input with the participant carried and the name left empty. Empty installation → one row,
   `` `mao participants set --name <you>` stores the first one ``. Participants only, as the order's trap says: no team,
   no roster, no member.
2. `plugins/participants/package.json` — the `./tui/people` export, the `@maocode/cli-plugin` dependency and the
   `maocode.tui` row (`screen: people`, `operations: [participants.list, participants.get, participants.nickname]`).
3. `apps/tui/package.json` and `apps/tui/src/app/screens.gen.ts` — one dependency line and the regenerated row. Neither
   is in the order's `Own:`; without them `/people` is `unknown command /people` (finding 1).
4. `apps/tui/test/screen-people.test.ts` (new, 2 tests) and five frames in `apps/tui/test/__screens__/`: the list at
   80×24 and 120×40, the empty installation, the nickname's result, and the list after the nickname.
5. `pnpm-lock.yaml` — the two workspace specifiers the above added, written by `pnpm install --lockfile-only`.

**Red first, on unchanged code** (the screen did not exist, so `/people` was not a slash row at all):

```text
$ pnpm exec vitest run apps/tui/test/screen-people.test.ts
 × the people screen > lists everyone this installation knows, reads the one Enter picks, and nicknames one
   AssertionError: the slash list carries the plugin screen and the operation it loads:
   expected '┌─ threads 0 ──────────┐┌─ new thread…' to include 'People · participants.list'
 × the people screen > on an installation that knows nobody, offers the one command that names the first
   no frame showing the empty people screen after 10 s; last frame:
   │ /people
   local  ● idle  default  pair <lease>  unknown command /people: type / for the
```

**Green**, after the screen, the manifest row and the two registration lines (snapshots then re-run under `CI=true` to
prove they hold):

```text
$ pnpm exec vitest run apps/tui/test/screen-people.test.ts
 ✓ the people screen (2)   868ms
$ pnpm exec vitest run plugins/participants/test apps/tui/test/screen-people.test.ts \
    apps/tui/test/screens-registry.test.ts apps/tui/test/core-screens.test.ts
 Test Files  6 passed (6)   Tests  29 passed (29)
```

The frame the landing line pins, at 80×24:

```text
│ ┌─ People · 3 ─────────────────────────────────────────────────────────────┐ │
│ │ › ● Alex     human · seen here · no nickname · set here                  │ │
│ │   ▫ Phone    device · seen here · no nickname · set here                 │ │
│ │   ▸ Scout    agent · seen here · no nickname · set here                  │ │
│ │ [⏎] Read  [n] Nickname  [esc] close                                      │ │
```

**Measured loop.** First red run `06:36:05`, first green frame test `06:38:21` — 2 min 16 s of test runs for the
declaration, the manifest row and four snapshot files. The bulk of the session before that was reading: the contracts
(`participants.get/list/nickname`), three neighbouring screens, and `apps/tui/src/app/update.ts`, which is where the two
worst findings live — nothing in the recipe says that a screen's `form` action loses the screen behind it, or where the
form's caret lands.

**Gates:** `node --run typecheck` (current), `node --run lint` (0 errors, every warning rule within its cap after the one
refactor below, no cycles, knip within caps), `node --run fmt:check`, `node --run regen -- --check` (every generated file
current), `node --run features:check` (297 warnings, the map's existing holes — `workspace-jj/remove`, `members`, `team` and the
plugin's own `cli` evidence among them; not one of them names the new screen or a `tui` surface, since
`features.json` still lists only `cli`, `agent` and `mcp`). The lint ratchet stopped the first draft: the row sort was one ternary too deep for
`no-deeply-nested-ternary` (the row sort), so the comparator became `byName` with early returns — the rule was right, and it cost one edit.

**Verified:** `pnpm exec vitest run apps/tui/test/screen-people.test.ts plugins/participants/test
apps/tui/test/screens-registry.test.ts apps/tui/test/core-screens.test.ts` → 29 passed.
**Unverified:** the screen on a remote connection (the `when` gate accepts one whose tool list carries
`participants.list`, and `participants.list` is `@admin` data on a server, so a remote `/people` may list nothing); and
the agent's run against A27's, which lives in another workspace this session cannot read (finding 10).

| #  | Friction                                                                                                                                                                                                                                                                                                                                                                                                    | Severity | Evidence                                                                                         | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                                              |
| -- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | A screen needs two registration files no recipe and no `Own:` list names: the plugin as a dependency of `apps/tui/package.json`, and the regenerated `apps/tui/src/app/screens.gen.ts` row. Until both exist the screen is not reachable at all — `/people` is "unknown command" — so the failing test cannot go green inside `Own` (V28 finding 1, unchanged)                                             | Medium   | `apps/tui/package.json:47`; `apps/tui/src/app/screens.gen.ts:29`; the red frame above          | Give every TUI order both paths in `Own:`, or have `regen` also write the dependency line it needs. Seam: the generator that already writes `screens.gen.ts` knows the module it imports.                                                                                                                                                 |
| 2  | A screen module's first line imports `@maocode/cli-plugin/tui`, so the plugin must depend on `@maocode/cli-plugin` — and `regen` fails as `Cannot load @maocode/participants/tui/people: ERR_MODULE_NOT_FOUND: Cannot find package '@maocode/cli-plugin'`. The error names the screen's import, never the `package.json` line that is missing, so the fix is a guess on the first TUI screen a plugin ships | Medium   | `plugins/participants/src/tui/people.ts:1`; `node --run regen` output of this session           | Catch the module-not-found in `tooling/plugin-surfaces/generate.ts` and say "add `@maocode/cli-plugin` to `<plugin>/package.json`". Seam: the generator that loads the module.                                                                                                                                                            |
| 3  | A screen action with `after: 'form'` does not come back to the screen: the result carries `screen: ''` (`ScreenAction` results carry `msg.id`), so `esc` drops to the composer and the list behind is never read again. The test had to retype `/people` to see the nickname it had just set, and a person loses the row they were on                                   | Medium   | `apps/tui/src/app/update.ts:1786` (`screen: ''`) against `:1758` (`screen: msg.id`); the reopened `/people` in `apps/tui/test/screen-people.test.ts` | Carry the screen id on the `Invoke` command a form's `enter` runs, as `ScreenAction` does: one field, then `esc` returns to `openScreen`. Seam: the `OpForm` submit in `update.ts`.                                                                                                                                                     |
| 4  | The form a screen action opens puts its caret at index 1 — just after `{` — so the "one-line field" is the whole JSON input with the cursor in the wrong place: typing a nickname straight away yields `{Captain"participant":…}` and an invalid-input error, and the person must press `end`, `left`, `left` to reach `"name":""`. The palette's own form lands on the first empty value instead | High     | `apps/tui/src/app/update.ts:924` (`input: { text: input, caret: 1 }`) against `inputSkeleton` at `:519`; `term.press('end', 'left', 'left')` in the new test | Reuse `inputSkeleton` for a screen action's form, or let an action's `input` return `{ value, caret }` so the screen says where the field starts. Seam: what an `ScreenAction.input` may return.                                                                                                                                         |
| 5  | `participants.nickname`'s exposure render is `{kind}:{participant}`, and a participant id already carries its kind, so the result view reads `Captain · agent:agent:scout`                                                                                                                                                                                                                                    | Low      | `plugins/participants/src/plugin.ts:332`; `apps/tui/test/__screens__/flow-people-nicknamed-80x24.txt` | Render `{participant}` alone, or `{name} · {kind}` — the id already says what it is. Seam: the exposure's `render` template.                                                                                                                                                                                                             |
| 6  | The order asks each row for "where seen", and `Profile` has no field for it: `source` is where the *name* came from, `installation` is which installation announced the profile. The screen had to invent two words (`seen here`, `seen from …<tail>`) and a `source` gloss (`set here`, `your nickname`, `announced by it`)                                                                                  | Low      | `plugins/participants/src/contracts.ts:52-69` (`Profile`); `plugins/participants/src/tui/people.ts:25-39`     | Either name the row's meaning in the order ("the name's source") or add `seen: 'here' \| 'peer'` to `Profile` so every renderer says the same thing. Seam: the profile contract, one field.                                                                                                                                                |
| 7  | A new frame test cannot record its first snapshot under `CI=true`: vitest reports `Snapshot … mismatched` and writes no file, so a fresh screen's first gate run reads as a broken frame rather than "these files do not exist yet". `CI=false … -u` is what records them, and no recipe says so                                                                                                                    | Medium   | this session: `pnpm exec vitest run apps/tui/test/screen-people.test.ts` → 2 mismatched, `ls __screens__ \| grep people` empty | One line in the TUI recipe: "record new frames with `CI=false pnpm exec vitest run <file> -u`, then re-run under `CI=true`". Seam: the recipe, or a `test:frames` script.                                                                                                                                                                |
| 8  | The order's `Own:` list forbids `plans/work/README.md` while its rules require a row there for every new `plans/work` file (U30 finding 9, V28 finding 9, unchanged); the row was added anyway, as both precedents did                                                                                                                                                                                       | Low      | this order's `Own:` against its rule 4                                                            | Name `plans/work/README.md` in `Own:` for every dogfood order.                                                                                                                                                                                                                                                                          |
| 9  | `plugins/participants/features.json`'s `names` row still says `surfaces: [cli, agent, mcp]` while a terminal surface now exists. `features:check` asks a plain TUI screen for no scene, so the map silently understates the feature instead of asking for one (V28 finding 7's cousin: it complained there and not here)                                                                                      | Low      | `plugins/participants/features.json:8`; `node --run features:check` full output                   | Add `tui` to `surfaces` and one `evidence: { tui: { screenshots: [two of the five frames] } }` block in the order that owns `features.json`. Seam: the feature map's evidence schema.                                                                                                                                                    |
| 10 | The order's "supervisor compares the agent's run with A27's" cannot be carried out from one worktree: A27's branch and its frames are not readable here, so this report compares the loop with V28's instead                                                                                                                                                                                                  | Low      | no A27 path in this workspace; `plans/work/dogfood-v28.md` used for the comparison               | Have the lead do the A27/A28 comparison when both land, or point the order at the sibling workspace's path. Seam: the dispatch, not the code.                                                                                                                                                                                            |

**Fit.** The seam the order named held: `participants.get`, `participants.list` and `participants.nickname` were enough,
so no operation, Schema, setting or key was added — the screen is one declaration, two row mappers and two actions. The
cost sat exactly where the recipe is thinnest: registration (findings 1–2) and the form a screen action opens (3–4),
which together are why the test needed `end`, `left`, `left` and a second `/people` to prove one keystroke's worth of
work.
