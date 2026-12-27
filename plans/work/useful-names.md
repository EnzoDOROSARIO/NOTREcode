# Useful names: a thread keeps a name that still says what it is about

**Status: `CANDIDATE`, 2026-12-22. First version, four slices.** Orchestrator's decision, the owner may veto. Base
`main@origin` `37b47f4c4557`; every number was read read-only from the live database
(`file:~/.notrecode/data/notrecode.sqlite?mode=ro`, 2026-12-22). Council: three providers, two rounds, median 5 then 6.

`plugins/thread-titles` names a thread **once**, after its first answer, and never again (`plugins/thread-titles/README.md`
"When a thread is retitled" §1), so a thread that lives for days keeps the name of its first hour: the owner's main
thread holds 50 699 messages over 7 days, titled after the problem of its first hour.

## 1. Who named a thread is stored, not guessed

| Source | Written by | Changed automatically? |
| --- | --- | --- |
| `first-message` | `ThreadTitles.fromMessage` (`plugins/threads/src/titles.ts:42`) | yes, by the trigger below |
| `generated` | the plugin or this thread's agent | yes, by the trigger below |
| `person` | the rename field, `notre chat --title`, an accepted suggestion, an undo | **never** |
| `delegating-agent` | `agent.delegate { title }`, an `mcp` client's own title | **never** |
| `unknown-legacy` | a name from before this slice that no rule can attribute | **never** |

Plus `title_previous`, `title_locked`, `title_renamed_at`. Backfill `first-message` only where the stored name equals
`fromMessage(first message)`; everything else is `unknown-legacy`, because a pre-slice generated name and a pre-slice typed
name are the same string to us. Today the plugin infers "nobody named this" from that comparison
(`plugins/thread-titles/src/plugin.ts:116-121`) and no column records it: migration beside the existing ones
(`plugins/threads/src/store.ts:63-64,147`), each write path stamping the source.

## 2. One guarded write

`threads.proposeTitle { thread, expectedTitle, title }`: compare-and-set on the current name, eligibility (source not
`person`, `delegating-agent` or `unknown-legacy`, not `title_locked`), **at most one change per thread per 7 days**. It
leaves `updated_at` alone — today `renameThread` writes it (`plugins/threads/src/store.ts:790-796`), which would make an
idle thread look active — and keeps that function's search-index writes (`:797-799`). The source is stamped from the
**invocation's author**, never an argument: a person's call records `person`, an agent's `generated`. `threads.rename` from
an agent obeys the same rules (`plugins/threads/src/contracts.ts:689`, a tool at `plugins/threads/src/exposures.ts:57`), so
the caps cannot be walked around.

## 3. One trigger, and the name rules

**The checkpoint.** Every 12th message from the person, once a day at most, for a thread ≥48 h old whose name is
`first-message`, `generated` or `unknown-legacy`, the answering agent is asked in the brief of the turn it already runs:
"does this name still say what this thread is about? If not, propose one." No model call of its own: the brief exists for
installations without a title model (`plugins/thread-titles/src/agent-named.ts:27-33`) and rides two seams (`:79-97` for a
CLI turn's instructions, `:107-118` for `agent.context.inject`). It must reach a mature thread too: the current hook returns
early past message 50 (`plugins/thread-titles/src/plugin.ts:158`), which this slice fixes.

**The name rules, in the prompt and the brief** (`plugins/thread-titles/src/prompt.ts:10-11,14-15,21,26`): subject first, a
noun phrase naming the system or problem then the action (`Landing refusals: base status to landers`); ≤44 characters, 2–6
words, because a row clips around 46 (`plugins/threads/src/titles.ts:13` keeps its 60-character store cut) and a 390 px row
shows about 28, so the first two words carry the subject; a PR or issue number kept verbatim after the subject
(`PR #82: solo-off and the sharing model`); one language, the person's, nothing translated; never a completion claim, the
words thread/session/task, a model or tool name, or a deliverable unless it is the subject.

## 4. What the person sees

- **A toast with Undo** — "Named *Landing refusals: base status to landers* · Undo" for 8 s, the shape the list has
  (`plugins/threads/src/ui/thread-list.ts:1455-1459`); Undo restores `title_previous` and stores `person`, never to be taken back.
- **The title menu** gains two lines: who named it ("you" / "generated after the first answer by <model>, <time>" / "the
  agent that started this thread"), and "Keep this name" → `title_locked`, cleared back to the name's earlier source.
- **One suggestion for an old name of unknown origin**, in the thread header — "This name is 8 days old, rename to *…*?" — applied only when the person accepts it, then stored as `person`.

## The 20 threads this rule was checked against

Read-only, 2026-12-22. Four change, sixteen are kept; a pre-slice name of unknown origin starts as a question, not a write.

| # | Today | Under this rule | Verdict |
| --- | --- | --- | --- |
| 1 | Debugging fullscreen setup and stuck thread progress | Fleet work: landings, tests, memory | changed (suggested: 50 699 messages, 7 days) |
| 2 | Megacook: decentralized landing queue (no single lander) | same | kept (56 characters: clipping is not a reason to paraphrase) |
| 3 | Debugging banner layout shifts and file panel errors | same | kept |
| 4 | Web sync engine: land the plan, start S0/S1 | same | kept |
| 5 | - this thread http://127.0.0.1:7340/?view=thread&thread=ec1… | Thread host takeover: the second gap | changed (a URL is not a name) |
| 6 | comp-s4-cli-testing-a12 | same | kept, named by the MCP client that started it |
| 7 | LAND-ALL now + merge-queue policy (item 51, meta) | same | kept, typed by the person (the number stays) |
| 8 | Megacook: storage engine beyond plain SQLite | same | kept |
| 9 | Megacook: goals take checkable done-when conditions | same | kept |
| 10 | Composition lead: finish plans/work/composition-from-profiles.md to 100% | Composition from profiles: lead to 100% | changed (72 characters, a path where a name belongs) |
| 11 | Serve memory: cut notre serve RSS | same | kept |
| 12 | Quiz project kickoff and tech stack questions | same | kept |
| 13 | ROOT FIX: no silent stalls (hung runs, executors ending turn while waiting) | same | kept (75 characters: shortening it is a cosmetic paraphrase) |
| 14 | Thread view: one place per running thing, sticky subagents bar, cards polish (council) | same | kept |
| 15 | Panels & rails: scoping, organize both rails, floating cards (meta: ask-rephrased → replicate-best → council) | same | kept, typed by the person (109 characters, still never touched) |
| 16 | Header '…' menu no-op + sidebar hot icon row/hovercard | same | kept, named by the MCP client |
| 17 | Landing queue panel: sticky tabs + sticky current group header | same | kept |
| 18 | this threads needs debugging @thread:ae2be877-ed41-4a45-a3a… | Thread host: stuck runs and the queued prompt | changed (a name that points at another thread) |
| 19 | seems like we have multiple stuck/running thread etc due to… | same | kept (2 messages: nothing to name yet) |
| 20 | Megacook: names of threads and tabs that say what they are about | same | kept |

## Cost per day, from this installation's real numbers

Last 7 days: 97–233 threads created a day, of which **person-started 0–73, average 38** (12-16: 45, 12-17: 42, 12-18: 2,
12-19: 0, 12-20: 73, 12-21: 65, 12-22: 39); 64–155 messages a day from the person against 60 000–101 000 from agents; 285
threads carried a message from the person, of which **29 hold over 2 000 messages** — all a change can apply to.

The first name stays a model call, ≤38 a day typical and 73 at peak (2 000 characters of the first message, 1 000 of the
first answer: `plugins/thread-titles/src/prompt.ts:14-15,26`; ≈800 input tokens, ≤200 output). **A change costs no call**: the
agent writes it inside a turn already running. One change per thread per 7 days over 285 threads bounds the work at ~40 a
day if everything moved; 2–6 a day is what the 29 long-lived threads produce. 38 calls a day ≈ 30 k input and 2 k output
tokens ≈ **$0.003/day** at the cheapest listed row ($0.07/$0.281 per M, `notre models list`), 0 on the agent path: money is
not the constraint, the call quota is: `models.recommend` filters on key presence, not quota
(`plugins/models/src/models-plugin.ts:217-219`), so with both `opencode-go` accounts spent the first-name call fails today
(`plugins/thread-titles/src/plugin.ts:162-167`).

## The first version, four slices, in this order

| # | What | Files |
| --- | --- | --- |
| 1 | Source, previous name, lock: five values, backfill by text equality, everything else `unknown-legacy`, a person's name never changed | `plugins/threads/src/store.ts:63-64,147`, `plugins/threads/src/portable.ts:1121`, `plugins/threads/src/contracts.ts` |
| 2 | `threads.proposeTitle`: compare-and-set, eligibility, one change per 7 days, no `updated_at`, index writes kept, source from the author; `threads.rename` from an agent obeys it | new `plugins/threads/src/title-proposals.ts`, `plugins/threads/src/store.ts:790-799`, `plugins/threads/src/contracts.ts:689`, `plugins/threads/src/exposures.ts:57` |
| 3 | The checkpoint every 12th message, once a day, thread ≥48 h, through a hook that runs past message 50; the name rules in prompt and brief | `plugins/thread-titles/src/plugin.ts:150-168`, `plugins/thread-titles/src/agent-named.ts:27-118`, `plugins/thread-titles/src/prompt.ts:10-26` |
| 4 | Toast with Undo, the title menu (who named it, "Keep this name"), the suggestion for an `unknown-legacy` name | `plugins/threads/src/ui/thread-list.ts:420,1455-1459`, the thread header |

## Later, only if the first version falls short

- The pivot accelerator (markers in any language, 3 new content words; 12 new characters where the segmenter finds no word boundary, for CJK).
- The silent repair of a `generated` name sharing no word with the last 20 messages from the person.
- A per-installation daily cap on changes.
- Holding a row whose pointer is on it before redrawing a new name.
- `titleModelState`: asking the agent for the first name too when the accounts are spent, plus the ask-once consent for a new provider.
- The browser tab title (`apps/web/index.html:16` is a constant `<title>NOTREcode</title>`) and the TUI terminal title (no OSC 0/2 under `apps/tui/src`): neither follows a rename today.
- The live width capture at 1280 and 390 px, to confirm the 44 and 28 characters.
- Rejected outright: renaming on a schedule or per turn (60 000–101 000 agent messages a day), a second model call per turn, "never rename a thread older than N days", freezing through `threads.mark pin` (it moves the row's section, per person).

- [ ] A title turn's usage row names no thread and no project: `plugins/agent-runtimes/src/turn.ts:1597-1600` writes `usage.record` without `thread` for a temporary thread, and the project is read from the thread, so the row has neither, while the temporary thread itself is deleted after the turn: what a generated title spends cannot be found by thread or project in `usage.report`. Give the row the thread a person asked from and that thread's project, or a purpose of its own that groups them. Waits for the next pass over the usage rows, because it changes what a row stores; it starts with the count on a scratch database of what a month of generated titles adds (owner, 2026-12-26: "A title turn's usage row naming no thread stays for later") ^tsrt8k2p state:open owner:agent #internal

- [x] Generated titles shows two models and an open fallback at 1280 and 390 px, including what each model receives. Fleet run `7cf10733789eb7cc`, compared with the single-model pictures and Agents in `.tmp/titles-fallback/2026-12-27/`. ^tshp8k3m state:done owner:agent #internal

- [x] The line is checked on its base (`3b1ea304149`) but today's main (`1f1e7c8f1659`, 2026-12-26 23:5x) conflicts with it in five files: `apps/web/src/web/shell/thread-tab-acts.ts`, `packages/web-plugin/src/shell-channel.ts`, `plugins/threads/src/portable.ts`, `plugins/threads/src/ui/thread-list.ts` and `tooling/composition/test/apps-no-plugin.allow.json` — main wrapped a rename and a mark in `ThreadGuesses.during` and recounted the allow list. Each hunk takes main's wrapper with this line's `expectedTitle` and its title arm, the counted list is read off the check after the merge, and then ONE `node --run test:remote -- preflight` runs on the final tip; it starts with `jj rebase -b @ -d main@origin` (owner, 2026-12-26: "run ONE `node --run test:remote -- preflight` on the final tip") Done: rebased with `jj rebase -b @ -d main@origin` onto today's main, the five hunks resolved commit by commit (main's `ThreadGuesses.during`, `withoutApart` and allow-list counts kept, this line's `expectedTitle`, title arm and `generatingTitles` on top), and the preflight green on the merge with `24b2251fe10a` as `ad6e8b89d7a0a249`. ^tsrb8k4n state:done owner:agent #internal

- [x] Generated titles shows two models and an open fallback at 1280 and 390 px, including what each model receives. Fleet run `7cf10733789eb7cc`, compared with the single-model pictures and Agents in `.tmp/titles-fallback/2026-12-27/`. ^pw9c3rzn state:done owner:agent #internal

- [ ] The picker message now writes the selected fallback (red `4ba9db63c45cbf7f`, green `ccc10c3d20f5e732`). Exercise the picker gesture itself when a browser pass covers selection. ^m7rq2xvt state:open owner:agent #internal

- [x] The web page build failed on this line: `plugins/agents/test/agents-panel.system.test.ts` stops with `[builtin:vite-transform] Unexpected token` at `../../plugins/thread-titles/src/config.ts:39:3` (run `100bb017665b110b`). esbuild (unit runs) accepts the file, rolldown's vite transform does not, and the setting island now imports that module, so the whole page build is red until it is understood. The cause was ours, not `config.ts`: `helpTextsIn` cut the last property's help text up to `property.end` and left its trailing comma. Fixed below Enzo's four in `af117e19c979` (`helpTextsIn` cuts to the closing brace; test red `7a0e984cf76b482a`, green `fb0586f0c5b8a778`), and the page builds: `plugins/agents/test/agents-panel.system.test.ts` green on desktop and phone as `513273ecd2e8a4e2`. ^bld4kn7x state:done owner:agent #internal

- [x] The tip did not typecheck (42 errors, run `6e796d870c2cc5ef`); green now as `0e267eae1ac99a8b` with no `any` and no cast: `View.Content<M, R>`/`Children<M, R>` generics on the shared list, `import type` for `FallbackGroup`, `InvokeError` in `model.ts`, and the `migrate`/`migrations` imports the appended runs block needed. What it was: (1) `plugins/threads/src/ui/thread-list.ts` lost Enzo's `generatingTitles`, `clearGeneratingTitle` and the `TitleGenerationDone` message when the reshape took main's copy of that file during Enzo's conflict resolution; Enzo's own test still uses all three — restore them from Enzo's revisions (`jj evolog`, the PR). (2) The generic children types of `fallback-list.ts` and `fallback-list.kit.ts` (`Element<M, never>` against `Children<M>`), the island's `trigger:` string and `mark:`/`chevron:` props, and `FallbackGroup` imported as a value under `verbatimModuleSyntax`. (3) `model.ts`'s `failure` union misses `InvokeError`. (4) Two older ones in `plugins/runs/test/newest-plan.test.ts` (`migrate`, `migrations`) which look like the same reshape loss. Until it is green the line cannot land. ^typ3r0rs state:open owner:agent #internal

- [x] Enzo's thread-list wiring was missing; restored by a three-way merge of `64522a95043b` onto main's copy of `plugins/threads/src/ui/thread-list.ts` (one conflict, `archiveToast(title, also)`, kept main's; `pageOperations`, the `waiting` group and `archiveToast` all kept). Proof: typecheck green `0e267eae1ac99a8b` and `plugins/threads/test/thread-list.effect.test.ts` green in `5fc98de1432c1de9`. The source it came from: `plugins/threads/src/ui/title-generation.ts` survived intact (98 lines), so only `plugins/threads/src/ui/thread-list.ts` lost the feature. Our file is main's copy; `64522a95043b` holds the merged version with it. The hunks to re-apply onto main's file, keeping main's own later changes (`pageOperations` in the import, the `waiting` state group, `archiveToast`): the six `./title-generation.ts` imports, the `GenerateTitle`, `TitleGenerationDone` and `TitleGeneratingChanged` message variants, the `GenerateTitle` command, the `generate-title` row entry and its `G` key, the `generatingTitles` model field with `generatingTitleIds()` in init and the `generating-titles` subscription, and the row's busy shimmer. `plugins/runs/test/newest-plan.test.ts` needs the same check against main (`migrate`, `migrations`). ^thr3adlst state:open owner:agent #internal

- [x] One red left on the tip: `plugins/runs/test/newest-plan.test.ts > reads of the runs table that name no thread` expected `SCAN runs USING COVERING INDEX runs_newest` and got four steps (run `5fc98de1432c1de9`). It is a query plan, and this line changed `plugins/runs/src/journal.ts` and its migrations, so it was ours to reconcile rather than a test to relax. Reconciled by keeping the covering walk and leaving the hidden runs out through the partial index (see `^runspln2`): the statement plans `SCAN runs USING COVERING INDEX runs_newest`, `LIST SUBQUERY 1`, `SCAN runs USING COVERING INDEX runs_hidden`, `CREATE BLOOM FILTER`, and the whole file is green as run `121b005254222d47` (18 tests). ^runspln state:done owner:agent #internal

- [x] The `hidden` column left `runs_newest` again. Measured on an invented database of 300,000 runs and 10,000 threads (3,028 MB) on cachyos: `031-run-hidden` with `ALTER TABLE` + `CREATE INDEX runs_hidden` holds the write lock **212 ms**; the same migration rebuilt with `DROP INDEX runs_newest` + `CREATE INDEX runs_newest (updated_at DESC, run_id, hidden)` held it **1,105/1,322 ms**, and main's own `CREATE INDEX runs_newest` on that database costs 1,078 ms, so the rebuild was a second full scan of a 3 GB table for a column the list can reach another way. The list now leaves hidden runs out through `rowid NOT IN (SELECT rowid FROM runs INDEXED BY runs_hidden WHERE hidden = 1)`: the newest page plans a covering scan of `runs_newest` plus the small index (0.29 ms/page against main's 0.06 on 100 rows), and the one-kind pick keeps its ordered `SEARCH p USING INDEX runs_state (state=? AND updated_at>?)` and stops at the limit (1.21 ms/pick against main's 0.39 and 0.47 with `hidden = 0` on the row). Both plan witnesses moved back with the code, and the file is green as run `121b005254222d47`. `035-thread-temporary` holds the lock 21 ms. ^runspln2 state:done owner:agent #internal

## Sources

Our code as cited above. References read 2026-12-22: `~/.references/opencode` `8fbc3def1` — a title regenerates from the
conversation only when a person empties it (`packages/server/src/handlers/session.ts:255-262`) and the runner names only an
untitled session (`packages/core/src/session/runner/llm.ts:217`); `~/.references/t3code` `6c0626ae6` — regeneration is a
person's command (`apps/server/src/orchestration-v2/Orchestrator.ts:6133-6140`) under the durable-subject doctrine of
`packages/provider-core/src/server/textGenerationPrompts.ts:415,422-443,489`; `@wierdbytes/pi-autoname` names in 2–6 words
and writes the terminal title. The post and its gist were read as data only.
