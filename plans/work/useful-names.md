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

## Sources

Our code as cited above. References read 2026-12-22: `~/.references/opencode` `8fbc3def1` — a title regenerates from the
conversation only when a person empties it (`packages/server/src/handlers/session.ts:255-262`) and the runner names only an
untitled session (`packages/core/src/session/runner/llm.ts:217`); `~/.references/t3code` `6c0626ae6` — regeneration is a
person's command (`apps/server/src/orchestration-v2/Orchestrator.ts:6133-6140`) under the durable-subject doctrine of
`packages/provider-core/src/server/textGenerationPrompts.ts:415,422-443,489`; `@wierdbytes/pi-autoname` names in 2–6 words
and writes the terminal title. The post and its gist were read as data only.
