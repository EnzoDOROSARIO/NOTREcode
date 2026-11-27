> Status (2026-11-27): **Partly landed**. A/B (head/tail pruning and loaded skills), C (route reasoning defaults): qnqspros, xlxusoxm; other chunks not confirmed here.

# Plan: agentloop-small (wave 5) — VISION §3.21, §3.25, §3.26, §9.12, §3.12

Base: `main@origin`. Read AGENTS.md first. Executor brief: `.tmp/wave5-executor-brief.md` (follow it).

## Triage (measured 2026-11-25 by reading code at thread-410c9f)

| Item | Verdict | Evidence |
| --- | --- | --- |
| §3.21 goals stop on no progress, continue with a reason | **DROP: already done** | `plugins/goals/src/rules.ts:46-57` idle/stall rule; `plugin.ts:251-269` pauses `stalled` after `stallRounds` (default 3, setting `goals.stallRounds`); `goals.extend` requires `justification` (`contracts.ts:230-234`); resume is human-only. Tests: `goals.test.ts` "rounds that repeat themselves pause the goal as stalled…", "stall guard: … cannot extend after an idle round…". Lead flips VISION §3.21 ○→✓. |
| §3.26 pruning keeps head/tail | **Chunk A** | `history.ts:176` replaces the whole result with `prunedPlaceholder`. User pref (plans/24 row 3, dshfiles `tool-result-pruner`): head 4096 / tail 1024 chars. |
| §3.25 compaction keeps loaded skill names | **Chunk B** | `compaction.ts:112-129` summary = model text only; a `skills.get` call in the summarized head is lost. Port of `~/dev/dshfiles/plugins/@dshfiles/context-compaction/src/loaded-skills.ts` (names mode only, MIT, same author). |
| §9.12 default reasoning effort per route | **Chunk C** | `rg reasoningEffort plugins/agent-loop/src` → 0 hits: nobody sets it; `ModelsSettings` (`plugins/models/src/config.ts:6-14`) has no per-model default. |
| §3.12 subagent questions reach the person via the parent | **Chunk D** | `questions.ts:209-235`: question stored with the child `threadId`; notification and the timeline card exist only in the child thread. Parent edge exists: `threads.tree` nodes carry `parent: { threadId, kind: 'delegation' }` (delegation calls `threads.link`, `plugins/delegation/src/plugin.ts:248`). |

## Executors and files

| Executor | Chunks | Files (only these) |
| --- | --- | --- |
| flash-1 | A then B (same files, **in this order**, one workspace) | `plugins/agent-loop/src/{history,compaction,context-report,settings,settings-contracts}.ts`, `plugins/agent-loop/test/{history,compaction}.test.ts`, `plugins/agent-loop/README.md` (§ "Design decisions" item 10 + config example line 83 only) |
| flash-2 | C | `plugins/models/src/{config,models-plugin}.ts`, `plugins/models/test/models.test.ts`, `plugins/models/README.md`, `docs/catalog/models.md` |
| flash-3 | D | `plugins/agent-loop/src/{question-contracts,questions}.ts`, `plugins/agent-loop/test/questions.test.ts`, `plugins/agent-loop/README.md` (questions paragraph only) |

Shared: `plugins/agent-loop/README.md` (flash-1 and flash-3, different paragraphs; lead lands flash-1 first).
**Do NOT touch**: `VISION.md`, `plans/*`, `docs/reference/*` (owned by task "small" chunk A; lead runs `node --run docs:build` after
landing), `apps/web/**`, `apps/cli/src/profile.ts`, `plugins/ai-accounts/**`, `plugins/webmcp/**`, `.agents/**`,
`plugins/agent-loop/test/harness.ts`, `plugins/agent-loop/ui/**`.

Traps: `node --run`, never `pnpm run`. Default test timeout 2 s; a timeout under load → rerun that file alone. Run one file:
`pnpm exec vitest run <full path>`. `Schema.Struct` decode ignores unknown keys, so "before" runs fail on assertions, not on
decode. No `as` casts, no `node:*` imports, arrow functions, one-object params.

---

## Chunk A — §3.26 head/tail pruning (flash-1, first)

Design: the compaction marker records what it kept (`kept: { headChars, tailChars }`), so the prompt builder (which has no
compaction settings) reproduces the same pruned text forever (stable prompt prefix). Old markers have no `kept` → old
placeholder (existing test `history.test.ts:58-79` must stay green unchanged).

A1. `settings-contracts.ts` `CompactionSettings` (after `pruneMinChars`, L77) add:
```ts
  /** Characters kept from the start of a pruned result, cut back to a line end. Default 4096; 0 with pruneTailChars 0 drops the whole result. */
  pruneHeadChars: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Characters kept from the end of a pruned result, cut forward to a line start. Default 1024. */
  pruneTailChars: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
```
A2. `settings.ts` `ResolvedCompaction` (L103) add `readonly pruneHeadChars: number; readonly pruneTailChars: number`;
`compactionOf` (L115) add `pruneHeadChars: compactionSettings.pruneHeadChars ?? 4_096, pruneTailChars: compactionSettings.pruneTailChars ?? 1_024`.
A3. `history.ts`:
 1. `CompactionMarker` add `kept: Schema.optionalKey(Schema.Struct({ headChars: Schema.Int, tailChars: Schema.Int }))` with a
    doc comment "What each pruned result keeps; absent on markers written before head/tail pruning (whole result dropped)".
 2. Export `type PruneKeep = { readonly headChars: number; readonly tailChars: number }`; `const dropAll: PruneKeep = { headChars: 0, tailChars: 0 }`.
 3. `ThreadHistory.pruned` becomes `ReadonlyMap<string, PruneKeep>`; in `historyOf` `const pruned = new Map<string, PruneKeep>()` and
    `for (const id of marker.pruned) pruned.set(id, marker.kept ?? dropAll)`.
 4. Add and export `prunedResult`:
```ts
export const prunedResult = (output: Schema.Json, keep: PruneKeep) => {
  const text = typeof output === 'string' ? output : JSON.stringify(output)
  if (keep.headChars + keep.tailChars === 0 || keep.headChars + keep.tailChars >= text.length) return prunedPlaceholder
  const rawHead = text.slice(0, keep.headChars)
  const head = rawHead.includes('\n') ? rawHead.slice(0, rawHead.lastIndexOf('\n') + 1) : rawHead
  const rawTail = keep.tailChars === 0 ? '' : text.slice(-keep.tailChars)
  const tail = rawTail.includes('\n') ? rawTail.slice(rawTail.indexOf('\n') + 1) : rawTail
  return { pruned: `${text.length - head.length - tail.length} characters removed from the middle to save context; call the tool again if you need them.`, head, tail }
}
```
 5. `toModelMessages` L176: `const keep = history.pruned.get(part.callId)` then `result: keep === undefined ? part.output : prunedResult(part.output, keep)`.
A4. `compaction.ts`: `const keep = { headChars: input.settings.pruneHeadChars, tailChars: input.settings.pruneTailChars }`;
L81 → `const pruned = new Map([...history.pruned, ...newlyPruned.map(id => [id, keep] as const)])`; both `write({...})` calls
(L109, L123) add `kept: keep`. `write` (L92) already spreads `marker` into `data`; keep it.
A5. `context-report.ts` L78: replace `prunedPlaceholder` with
`prunedResult(part.output, { headChars: compaction.pruneHeadChars, tailChars: compaction.pruneTailChars })`; fix the import.
A6. Tests (write first, show failing, then A1–A5):
 1. `history.test.ts` new `it('a marker that kept head and tail shows the first and last lines of a pruned result', …)`:
    marker seq 5 `{ summary: null, throughSeq: null, pruned: ['c1'], kept: { headChars: 12, tailChars: 8 } }` over a
    `ToolResult` whose `output` is the string `'line-one\nline-two\nmiddle-stuff-here\nline-end\nlast\n'` (build parts inline).
    Expect `result` deep-equals `{ pruned: '<n> characters removed…', head: 'line-one\n', tail: 'last\n' }` (compute n in the
    test as `text.length - 9 - 5`). Before: gets the placeholder → fail.
 2. `compaction.test.ts` new `live('pruning keeps the head and tail of a large old result', …)` copying the "prunes large old
    tool results first" test (L82-121) with `compaction: { ...compaction, pruneHeadChars: 100, pruneTailChars: 50 }`; assert
    `result.result` has `head` starting with `'{"text":"xxx'` and length 100, `tail` ending `'xxx"}'` length 50, `pruned`
    containing `` `${JSON.stringify({ text: 'x'.repeat(3_000) }).length - 150} characters removed` `` (= 2861; compute it, do not hardcode). Existing L117 assertion stays (3011 < 4096+1024 → placeholder).
A7. README: item 10 add one sentence "A pruned result keeps its first `pruneHeadChars` (4 096) and last `pruneTailChars`
(1 024) characters, cut to whole lines, as `@dshfiles/tool-result-pruner` does; the marker records the sizes, so changing
them never rewrites an earlier prompt." Config example L83 add `pruneHeadChars: 4_096, pruneTailChars: 1_024`.
Check: `pnpm exec vitest run plugins/agent-loop/test/history.test.ts plugins/agent-loop/test/compaction.test.ts plugins/agent-loop/test/agent-modes.test.ts` → all pass.
A and B land as one change in flash-1's workspace (the brief forbids `jj new`); describe it once at the end of B.

## Chunk B — §3.25 compaction keeps loaded skill names (flash-1, after A)

B1. `settings-contracts.ts` `CompactionSettings` add
`/** List the skills loaded before a summary under it, so the agent does not reload them. Default on: a few tokens. */ keepLoadedSkills: Schema.optionalKey(Schema.Boolean),`;
`settings.ts` `ResolvedCompaction.keepLoadedSkills: boolean`, default `?? true`.
B2. `history.ts`:
 1. `CompactionMarker` add `skills: Schema.optionalKey(Schema.Array(Schema.String))` ("Skills loaded before `throughSeq`, named under the summary").
 2. `ThreadHistory.summary` type → `{ readonly text: string; readonly throughSeq: number; readonly skills: ReadonlyArray<string> }`;
    `historyOf` L103: `summary = { text: marker.summary, throughSeq: marker.throughSeq, skills: marker.skills ?? [] }`.
 3. `summaryPreface = (summary: { text; skills })` → same text as today, plus when `skills.length > 0`:
    `\n\nSkills loaded before this summary (their instructions still apply; call skills.get again only to reread a detail): ${skills.join(', ')}`.
    L153 passes `history.summary`. The no-skill string must stay byte-identical (compaction.test.ts L61, history.test.ts L75).
 4. New `loadedSkills = (entries: ReadonlyArray<Entry>): ReadonlyArray<string>`: over `Self` entries, collect `ToolCall`
    parts with `tool === 'skills.get' || tool === 'skills_get'` and input decoded by
    `Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }))`; keep a name only when a `ToolResult` with that
    `callId` and `isError === false` exists in `entries`; unique, first-load order. Add `static readonly loadedSkills` to `Conversation`.
B3. `compaction.ts` before `callModel`: `const skills = input.settings.keepLoadedSkills ? [...new Set([...(history.summary?.skills ?? []), ...Conversation.loadedSkills(head)])] : []`;
L122 `summary: { text: answer.text, throughSeq, skills }`; L123 `write({ …, ...(skills.length === 0 ? {} : { skills }) })`.
B4. Tests first:
 1. `history.test.ts` `it('a summary names the skills loaded before it', …)`: marker `{ summary: 'old', throughSeq: 3, pruned: [], skills: ['tdd', 'jj'] }`;
    expect `messages[0].content` to include `'Skills loaded before this summary'` and `'tdd, jj'`. Plus
    `Conversation.loadedSkills` over self messages: ToolCall `skills.get {name:'tdd'}` + ok result, ToolCall `skills.get {name:'bad'}`
    + `isError: true` result, `fs.read` call → `['tdd']`.
 2. `compaction.test.ts` `live('a summary keeps the names of the skills loaded in the summarized turns', …)`: a fixture plugin in
    the test file (pattern: `fixtureTools` in harness.ts L170-183, `definePlugin`/`defineOperation`/`contribute` from
    `@maocode/kernel`) with op id `skills.get`, kind query, input `{ name: Schema.String }`, output `{ instructions: Schema.String }`,
    impl returning `{ instructions: 'y'.repeat(2_400) }`. Agent tools `['skills.get']`, `compaction` as L19; turns:
    `{ toolCalls: [{ id: 's1', name: 'skills_get', params: { name: 'tdd' } }] }`, `{ text: ['loaded'] }`, summary turn returning
    `{ text: ['SUM'] }`, then a capturing turn. Say "use tdd", run, say "next", run. Assert the captured request's first user
    message includes `'SUM'` and `'tdd'`, and `Conversation.markerOf` of the marker message in `messagesList` has `skills: ['tdd']`.
    Before: no `tdd` → fail. If the 2400-char result gets pruned instead of summarized, raise to `pruneMinChars: 100_000` in this test.
B5. README item 10: add "A summary names the skills loaded before it (`keepLoadedSkills`, on), carried into later summaries."
Check: same vitest command as A → pass. Re-describe:
`feat(agent-loop): keep pruned results' head and tail, and loaded skill names across compaction`.

## Chunk C — §9.12 default reasoning effort per model route (flash-2)

C1. `plugins/models/src/config.ts` `ModelsSettings` add (import `ReasoningEffort` from `./contracts.ts`):
```ts
  reasoningEfforts: Schema.optionalKey(Schema.Record(Schema.String, ReasoningEffort)).annotate({
    description: 'Default reasoning effort per model id (or provider prefix) when a request names none; the exact id wins.',
  }),
```
(If `.annotate` on `optionalKey` does not typecheck, annotate the inner `Schema.Record(...)` instead.)
C2. `models-plugin.ts` setup: `const efforts = settings.reasoningEfforts ?? {}` and
```ts
      const reasoningDefault = contribute(modelsInvoke).around({
        name: 'reasoning-default',
        band: 'innermost',
        before: ['usage'],
        wrap: next => request => {
          if (request.reasoningEffort !== undefined) return next(request)
          const effort = efforts[request.model] ?? efforts[providerOf(request.model)]
          return next(effort === undefined ? request : { ...request, reasoningEffort: effort })
        },
      })
```
`providerOf` comes from `./contracts.ts` (verify: `rg -n "export const providerOf" plugins/models/src`). Add
`...(Object.keys(efforts).length > 0 ? [reasoningDefault] : [])` to the returned array (fast path: no setting, no wrap). It is
`innermost`, inside `fallback` (`resilience`), so each model in a chain gets its own default. If `before: ['usage']` is
rejected by the kernel (`usage` absent when `usage: false`), drop `before`.
C3. Test first, `plugins/models/test/models.test.ts` new `describe('default reasoning effort')`, `it.effect` using
`modelsKernel([...], settings)` and `scriptedModels` turns as functions `request => { seen.push(request.reasoningEffort); return { text: ['ok'] } }`:
 1. settings `{ reasoningEfforts: { 'primary/m': 'high', backup: 'low' } }`: `ask('primary/m')` → `'high'`; `ask('backup/m')` → `'low'`;
    `{ ...ask('primary/m','hi'), reasoningEffort: 'medium' }` → `'medium'`; a model in neither (`other/m`) → `undefined`.
 2. With `fallbacks: [['primary/m','backup/m']]` and primary failing `{ fail: 'rate-limited' }` first → backup saw `'low'`.
 Before: all `undefined` → fail.
C4. Docs: `plugins/models/README.md` Operations item 1 append "`models.reasoningEfforts` fills `reasoningEffort` per model id or
provider when the request has none."; `docs/catalog/models.md` settings list add `models.reasoningEfforts` bullet (renumber).
Do not run docs:build (lead).
Check: `pnpm exec vitest run plugins/models/test/models.test.ts` → pass;
`node apps/cli/src/main.ts config schema --json | grep -c reasoningEfforts` ≥ 1 (if the CLI entry differs, find it with
`rg -n '"mao"' apps/cli/package.json`; report rather than improvise). Describe:
`feat(models): default reasoning effort per model route`.

## Chunk D — §3.12 a subagent's question is relayed to the parent thread (flash-3)

Design: when the asking thread hangs under a `delegation` edge, the question is also posted in the top thread of that chain
as a `ToolCall` part `questions.ask` (callId `question:<id>`, authored by the asking agent). The web timeline already draws a
tool row + `timeline.card:questions.ask` for any agent ToolCall (`apps/web/src/web/timeline.ts:139`), so no web change. The
card calls `questions.get { threadId, callId }`; `byCall` resolves the relay by its `questionId`. When answered, a
`ToolResult` with the outcome is posted to close the row. The parent agent's history ignores both (non-own agent messages
contribute only Text, `history.ts:75-84`). No message wakes the parent (no message trigger exists).

D1. `question-contracts.ts`:
 1. `Question` add `/** The top thread of the asking thread's delegation chain, where the question is relayed; absent when asked in a top-level thread. */ relayThreadId: Schema.optionalKey(Schema.String),`.
 2. `QuestionsOptions` add `/** Relay a subagent's question to the top thread of its delegation chain. Default on. */ relayToParent: Schema.optionalKey(Schema.Boolean),`.
D2. `questions.ts`:
 1. Migration `{ id: '002-questions-relay', run: … sql\`ALTER TABLE inbox_questions ADD COLUMN relay_thread_id TEXT\` … }`; `insert` writes `${question.relayThreadId ?? null}`.
 2. `delegationRoot = (threadId: string) => Effect<string | null>`: `kernel.invoke(threadsTree, { threadId })` (import from
    `@maocode/threads/contracts`), `Effect.orElseSucceed(() => null)`; map node `thread.id` → `parent`; walk up from
    `threadId` while `parent?.kind === 'delegation'` (guard 64 hops); return the top id, or `null` if it equals `threadId`.
 3. `relayCallId = (id: string) => \`question:${id}\``; `postRelay = (thread, part)`: read `messagesList { thread, order: 'desc', limit: 200 }`
    and skip when a part with the same `_tag` and `callId` exists; else `kernel.invoke(messagesSend, { thread, parts: [part] })`.
    Wrap with `Effect.catchCause(cause => Effect.logWarning(\`question relay to ${thread} failed; the question still waits in its own thread\`, cause))`.
 4. `ask`: after `threadId`, `const relay = settings.relayToParent === false || threadId === null ? null : yield* delegationRoot(threadId)`;
    build `question` with `...(relay === null ? {} : { relayThreadId: relay })`; after `insert`, if relay: `postRelay(relay,
    { _tag: 'ToolCall', callId: relayCallId(question.id), tool: questionsAsk.id, input: { question: input.question, options: [...question.options], multiSelect: question.multiSelect, questionId: question.id, askedIn: threadId } })`
    (encode options to plain JSON: `{ label, ...(description === undefined ? {} : { description }) }`). Then `notify`, then
    `const outcome = yield* wait(question)`; if relay: `postRelay(relay, { _tag: 'ToolResult', callId: relayCallId(question.id), output: { ...outcome }, isError: false })`; return outcome.
    The `known` path (L214-215) does the same ToolResult post when `known.value.relayThreadId` is set.
 5. `notify`: `thread: question.relayThreadId ?? question.threadId` (keep the null guard); when relayed add body line
    `Asked by a subagent in thread ${question.threadId}.` before the answer line.
 6. `AskedInput` add `questionId: Schema.optionalKey(Schema.String)`; in `byCall`, `if (asked.value.questionId !== undefined) return yield* byId(asked.value.questionId)`.
 7. `list` SQL: `AND (${threadId} IS NULL OR thread_id = ${threadId} OR relay_thread_id = ${threadId})`.
D3. Test first, `questions.test.ts` new `it.live("a subagent's question is relayed to the top thread of its delegation chain and answered there", …)`:
parent, child, grandchild threads (`createThread`), `threadsLink { threadId: child, parentId: parent, kind: 'delegation' }` and
grandchild→child (as alice; import `threadsLink`, `messagesList`). Fork `questionsAsk` as `agentIn(grandchild.id)` with options
Yes/No. Wait for a ToolCall `tool === 'questions.ask'` in `messagesList { thread: parent.id }` (loop with `Effect.yieldNow` like
`pendingOf`). Assert: `pending.relayThreadId === parent.id`; `questionsList { threadId: parent.id }` (alice) has `pending.id`;
`questionsGet { threadId: parent.id, callId }` returns `pending.id`; the inbox item for it has `thread === parent.id`. Answer
`Yes` as alice; join → `selected ['Yes']`; parent messages now hold a `ToolResult` with that callId and `output.status === 'answered'`.
Second case in the same test: `withQuestions({ relayToParent: false }, …)` → no ToolCall in the parent and no `relayThreadId`
(put it in its own `it.live`). Existing 4 tests stay green (a top-level thread has no relay). Before: no relay → fail.
D4. README (agent-loop) questions paragraph: one sentence on the relay and `questions.relayToParent`.
Check: `pnpm exec vitest run plugins/agent-loop/test/questions.test.ts` → 6 pass. Describe:
`feat(agent-loop): relay a subagent's question to the top thread of its delegation chain`.

---

## Done criteria (each executor, in its workspace)

1. flash-1: `pnpm exec vitest run plugins/agent-loop/test/history.test.ts plugins/agent-loop/test/compaction.test.ts plugins/agent-loop/test/agent-modes.test.ts plugins/agent-loop/test/agent-loop.test.ts` → 0 failed.
2. flash-2: `pnpm exec vitest run plugins/models/test` → 0 failed.
3. flash-3: `pnpm exec vitest run plugins/agent-loop/test/questions.test.ts plugins/agent-loop/test/agent-loop.test.ts` → 0 failed.
4. All: `node --run typecheck` → no error in your files; `pnpm exec oxlint <files>` → 0 errors; `pnpm exec oxfmt <files>`.
5. Report each new test's "before" failure line (run the test before the src change).

## Lead after landing

1. `node --run docs:build` once (after task "small" chunk A lands): `docs/reference/config.md` gains `models.reasoningEfforts`.
2. VISION: §3.21 ✓ (already built, tests above), §3.25 ✓, §3.26 ✓, §9.12 ✓, §3.12 ✓ (drop "a subagent's question is answered in its own thread").
3. Unverified until a browser check: the relayed card renders in the parent thread (`verify-maocode` scripted instance).
