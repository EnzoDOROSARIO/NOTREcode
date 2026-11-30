# dogfood B29: maocode's agent records the missing `mao backlog` commands (2026-11-30)

A dogfood session on the Mistral Vibe runtime in this worktree (`gb29-dogfood-backlog-cli`, off `main@origin`
`48f3f875a`). The task below was handed to the agent, the supervisor kept only what the agent produced and recorded where
the harness got in the way. This file is the report copy; the same table is in
`~/notes-gb29-dogfood-backlog-cli.md`.

**Task (verbatim).** plans/17 BL3: `mao backlog start`, `claim` and `reconcile` have no recorded output. Extend
`apps/cli/test/backlog.test.ts` so each runs on a scratch home with a seeded board and its output is recorded into
`apps/cli/artifacts/backlog-{start,claim,reconcile}.txt` when `MAOCODE_SCREENSHOTS=1`, compared otherwise. Fix any output
that is not obvious to a first-time user (golden rule 11), in the plugin that owns the command. Supervisor records
friction.

**What landed.**

1. `apps/cli/test/backlog.test.ts`: a `recording()` helper replaces the two `record()` bodies. With
   `MAOCODE_SCREENSHOTS=1` it writes the transcript (through `recordOutput`), and otherwise it reads the committed
   `artifacts/<name>.txt` and compares it line for line, so a recording that ages goes red instead of staying wrong. It
   covers all seven recordings in the file (`list`, `move`, `get`, `sync`, `claim`, `start`, `reconcile`), not only the
   three the order names.
2. `plugins/backlog/src/plugin.ts`: `backlog.reconcile` gets its first Text render, declared beside the operation in the
   plugin's own `exposeTools` entry.
3. `apps/cli/artifacts/backlog-reconcile.txt`: now the human output. `--json` still prints `ReconcileReport`, and the
   test asserts it separately.

**Found on arrival.** The three artifacts already existed on this base (`a1f888ea0`, "test(cli): prove the backlog claim,
start and reconcile verbs on the real CLI"), and they regenerate byte-identically on this Linux box: `git status` clean
after a `MAOCODE_SCREENSHOTS=1` run. What was missing was the other half of the order's sentence — the test only ever
wrote, never compared — and one real golden-rule-11 dead end: `mao backlog reconcile` without `--json` printed
`{"runs":[],"expired":[],"sources":[]}`.

**Dogfood, by hand, on a scratch home** (`MAOCODE_HOME=/tmp/b29home2`, a project with one item, `--no-color` off):

```text
$ mao backlog claim b:nqqt --holder.id someone --holder.kind agent --lease-minutes 30
b:nqqt	inbox	high	someone	Fix the login
$ mao backlog claim b:nqqt --holder.id other --holder.kind agent --lease-minutes 30   # exit 1
error: ClaimConflict (id nqqt, until 1796020327461)
hint: b:nqqt is claimed by someone; do not retry, pick other work (backlog.list ready: true) or ask them to release it
$ mao backlog start b:nqqt --wait   # claimed by someone else: the same refusal, exit 1
$ mao backlog start b:nnnn --wait   # before the fix, unchanged for start
b:<id> review: run <run> on thread <thread>
next: `mao runs show <run>` (a parked run: `mao runs approve <run>`), then `mao review list` (review gate: human)
$ mao backlog reconcile   # before the fix
{
  "runs": [],
  "expired": [],
  "sources": []
}
$ mao backlog reconcile   # after
no attempt is waiting for a person.
no tracker configured; add one under plugins.builtin.backlog.config.sources.
`mao backlog` shows the board; `mao backlog get <id>` opens one item.
```

**Failing-first (the comparison half, unchanged code).** With the new `recording()` in place and one committed sample
emptied (`: > apps/cli/artifacts/backlog-claim.txt`), so the order's "against an empty artifact" mutation:

```text
AssertionError: run MAOCODE_SCREENSHOTS=1 to refresh artifacts/backlog-claim.txt: expected '' to equal
'$ mao backlog claim <item3> --holder.id someone --holder.kind agent --lease-minutes 30\n'
  expected: '$ mao backlog claim <item3> --holder.id someone --holder.kind agent --lease-minutes 30\n'
  actual:   ''
```

Restored, the same run is green. The product half was red for a different reason under a plain run: the reconcile case
asserts the three human lines, which the JSON output does not contain, so the case failed until the plugin declared the
render and the artifact was re-recorded.

Gates on the change: `node --run typecheck` → `typecheck=0`; `node --run lint` → `lint=0` (ratchet, cycles, unused,
boundaries); `node --run regen -- --check` → `every generated file is current`; `node --run features:check` →
`features=0` (`backlog: 8 features, 0 missing, 0 broken, cap 0`, its "cli surface evidence is missing" warnings are the
same before this change); `node --run fmt:check` → see the commit; landing path:
`pnpm exec vitest run apps/cli/test/backlog.test.ts` → 2 passed, in both modes (write and compare), plus
`plugins/backlog/test/{poll,board}.test.ts` → 10 passed for the plugin's own suite.

**Verified:** `MAOCODE_SCREENSHOTS=1 pnpm exec vitest run apps/cli/test/backlog.test.ts` → 2 passed, `git status` clean
for the six artifacts it did not change; `pnpm exec vitest run apps/cli/test/backlog.test.ts` → 2 passed (compare mode);
`node apps/cli/src/main.ts backlog reconcile` on `/tmp/b29home2` → the three lines above.
**Unverified:** the same render through the built bundle (`node apps/cli/build.ts`) and through `mao serve`; the web panel
shows the same `ReconcileReport`, and no capture was taken.

| # | Friction | Severity | Evidence | Cheapest fix, and the seam |
| - | -------- | -------- | -------- | -------------------------- |
| 1 | `apps/cli/test/harness.ts`'s `recordOutput` only writes; it never compares. Every test that wants drift detection hand-writes the read-and-compare half (`thread-picker.test.ts:155-160`, `artifacts.test.ts:177-190`, and now both `record()` bodies in `backlog.test.ts`) — which is how `start`, `claim` and `reconcile` were recorded in `a1f888ea0` and could still age silently | High | `apps/cli/test/harness.ts:271-287`; `apps/cli/test/backlog.test.ts` `recording()` | Give `recordOutput` the compare-by-default behaviour (`MAOCODE_SCREENSHOTS=1` writes, otherwise `strictEqual` against the committed file, with the name in the message) and delete the three hand-written copies. Seam: `apps/cli/test/harness.ts`, one function; not in this order's `Own:`, so reported |
| 2 | `mao backlog reconcile` printed its report as pretty JSON without `--json`: a first-time user read `{"runs":[],"expired":[],"sources":[]}` and no next step, the only backlog verb with no `render` | High | this file's by-hand transcript; `plugins/mcp/src/harness-exposures.ts` (no `backlog.reconcile` entry) | Fixed here: a Text render in the plugin's own `exposeTools` entry (`plugins/backlog/src/plugin.ts`), the shape `plugins/compute/src/exposures.ts` and a dozen others already use |
| 3 | A dev checkout keeps serving the old exposure manifest after a built-in plugin's exposure changes: the cache (`apps/cli/src/exposed/manifest.ts`, `format: 7`) is keyed by config, trust, lock and CLI build, not by a built-in's source, so the new reconcile render stayed invisible on an existing `MAOCODE_HOME` until the home was thrown away. The file's own comment says the format bump is the designed remedy, so this change needs `format: 8` | High | `/tmp/b29home` (existing cache) → the JSON report; `/tmp/b29home2` (fresh) → the text; `apps/cli/src/exposed/manifest.ts:44-50` | Bump `format` to 8 in the same change that adds the render, and say in the comment that a render counts as a shape change. Seam: `apps/cli/src/exposed/manifest.ts`, one literal; lead-owned, so reported |
| 4 | One plugin's renderings now live in two files: every other backlog verb's render is in `plugins/mcp/src/harness-exposures.ts`, and the new one is beside the operation in `plugins/backlog/src/plugin.ts`, because this order's `Own:` names a backlog file and not the mcp catalog. `harness-exposures.ts` documents the split as intentional ("not repeated here except to add a `render`"), but nothing checks that a plugin's renders end up in one place | Low | `plugins/mcp/src/harness-exposures.ts:1342-1440`; `plugins/backlog/src/plugin.ts` `exposures` | Move the backlog block out of the harness catalog into `plugins/backlog/src/exposures.ts` (what compute, activity, advisor and the rest do) and leave the catalog for operations no plugin marks. Seam: `plugins/mcp/src/harness-exposures.ts`, one block, plus a file per plugin |
| 5 | `plans/17` BL3 says `start`, `claim` and `reconcile` "have no recorded output"; they were recorded in `a1f888ea0`, which is an ancestor of the revision this order's planner read. The executor's real gap was a different one (comparison, plus reconcile's rendering), so the order arrived half done and its `Failing-first:` line described a state that no longer existed | Medium | `plans/17-verification-debt.md:325`; `git log --oneline -1 a1f888ea0`; `git merge-base --is-ancestor a1f888ea0 origin/main` → yes | Read `git log -- <the artifact paths>` before writing a proof order's `Done:` and let it name whichever half is missing. Seam: the planner's fetch, and the BL3 row itself (lead-owned) |
| 6 | The dogfood recipe the order cites does not exist in an executor worktree (`.tmp/briefs/e/dogfood-e5.md` per Y29, and nothing under `.tmp` here), so the session rules came from the order text again: fifth report to say so, after K23 #4, U30 #5, Y29 #6 and this one | Low | `ls .tmp` → no such directory | Ship the rules inside the order, or point at a path a fresh workspace has |
| 7 | The order's `Own:` list names `plans/work/dogfood-b29.md` but not `plans/work/README.md`, while the same rules require a row for every new report: both cannot be satisfied (U30 #6, Y29 #7, still open) | Low | this order's `Own:` against its rule 4; the row added for this file | Name `plans/work/README.md` in `Own:` for every `plans/work` order |
| 8 | `mao backlog start` and `claim` needed no output fix: the refusal already carries the recovery path (`ClaimConflict` with "pick other work … or ask them to release it"), and `start` names the run, the thread and the two next commands. Worth recording as a negative result so the next dogfood pass does not re-open them | — | the by-hand transcript above | Nothing to change; keep the assertions that hold that text |

**Fit.** The seam the order named — the existing recorded cases in the same test — held: one helper replaced two
identical `record()` bodies, and the three transcripts it now compares were already true on this box. The one product
change stayed in a file the order allowed (a backlog file) rather than the mcp catalog, at the cost of the split in
finding 4. Finding 1 is the one worth acting on before the next recording order: the write-only helper is why a recording
can be stale without any test noticing, and three separate tests have now worked around it by hand.
