> Status (2026-11-27): **Landed**. A/B (per-panel recent cache and a windowed timeline): xuznsrtw; budget ledger in yovswkzn.

# Wave 5 plan: cached thread switch < 50 ms (plans/03 budget, gap audit P3, plans/17 W4)

Base: `main@origin` (0e20f893). Executors: `node tooling/agent-workspace/main.ts <name>`. Use `node --run <script>`, never
`pnpm run`. Default test timeout 2 s; system tests set their own with the reason. A test that times out while other suites
run: rerun it alone before you debug it.

## 1. Root cause (measured 2026-11-25, this Mac, headless Chromium 1280×800, dev server, 200-msg + 5-msg threads)

Scratch profiler `/private/tmp/claude-501/pswitch/profile.mjs` (click → marker in DOM → 1st rAF → 2nd rAF, plus CDP
`Profiler` and `Tracing`); the experiment diff is `/private/tmp/claude-501/pswitch/exp-final.patch`.

1. **It is not a cache, and it is broken.** `openThread` (thread-view.ts L944) resets `messages: []`; the panel then waits
   for a new `messages.watch` snapshot. But `messages:${threadId}` is a kept stream (`kept-streams.ts`, 5 s grace): switching
   back within 5 s reattaches to the old queue, whose snapshot was already consumed, so **the timeline stays empty for good**.
   Long reopen within 5 s: 8/8 never drew (10 s timeout). The committed bench hangs on this (ran 20 min, killed): its
   30 s guard is only checked once, before the MutationObserver.
2. **The teardown theory is refuted.** With a 5.5 s pause (fresh streams), to-long 61–77 ms, to-short 55–64 ms median. Trace
   per switch: style + layout + paint ≈ 3 ms; JS ≈ 43–45 ms in both directions (two renders: empty then full, the round
   trip, decoding the snapshot, Foldkit DevTools recording ≈ 6–8 ms dev-only). No DOM-removal hotspot.
3. **Fix measured** (experiment: per-thread message cache + a fresh watch per open): no failures; back-to-back switches
   to-long 49.1 / to-short 48.2 ms median, max 49.6 (2-rAF metric); first painted frame ≈ 32 ms; JS 14–20 ms per switch
   (6–9 ms with DevTools off). WB5 `live-streams.system.test.ts` still green.
4. **Windowing** saves ≈ 4.6 ms JS at 200 messages (not needed for the budget) but at 1000 messages cache-only is 63.3 ms
   (JS 57) vs 33.7 ms (JS 18.6) with the last 60 rows only. Phones run JS ~3–5× slower: windowing is chunk B.
5. The 2-rAF metric is frame-quantized: a back-to-back click lands at a frame start, so the floor is 3 frames ≈ 49 ms even
   with ~2 ms of work (raf2 − raf1 = 16–17 ms idle in every sample). See FEEDBACK in the reply; this plan keeps the metric.

## 2. Chunks

| Chunk | Executor | Files                                                                                                                                                   |
| ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A     | flash-1  | `apps/web/src/web/views/recent-threads.ts` (new), `apps/web/src/web/views/thread-view.ts` (**minimal, see §3**), `apps/web/test/thread-view.test.ts`, `apps/web/test/live-streams.system.test.ts`, `apps/web/README.md` (item 19 only) |
| C     | flash-2  | `bench/perf-budgets-2026-11-25/thread-switch.ts` (parallel with A)                                                                                      |
| B     | flash-1  | after A lands: `apps/web/src/web/timeline.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/test/timeline.test.ts`, `apps/web/test/thread-view.test.ts` |
| D     | lead     | `plans/14-gap-audit.md` (P3 L317, 10.13 L676), `plans/17-verification-debt.md` (W4 L102), `plans/03-harness.md` (note beside the budget L51) |

**Never touch:** `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`,
`plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`, `apps/web/test/dev-session.ts` (task "browser"),
`apps/web/src/web/kept-streams.ts`, and in `thread-view.ts` the other session's hunks: the `Message` union tail
(`DraftShared`/`OpenBudgets`, ~L100), `ThreadViewOut` (~L110), the `ReceivedMessages` case (L388–392), the `Failed` case
(L411), `styles` start (L517–519) and the composer error row (~L800). Every A/B edit below is outside those lines.

## 3. Chunk A — per-panel cache of recent threads + a fresh watch per open

**Lead: A touches `thread-view.ts` in 5 small hunks:** Model (2 fields after `thumbs`, L72), `subscriptions.messages`
(L422–437), `emptyModel` (L927), `openThread` (L944–951), one import. Nothing else.

A1. Write the failing tests first (in `apps/web/test/thread-view.test.ts`, new `describe('thread switch', …)` at the end):

```ts
const withMessages = (threadId: string, seqs: ReadonlyArray<number>) => ({ ...threadViewInitial(threadId, threadId), messages: seqs.map(message) })

describe('thread switch', () => {
  it('reopening a thread draws the messages it showed before the watch answers', () => {
    const away = openThread(withMessages('t1', [1, 2]), 't2', 't2', undefined)
    const back = openThread(away, 't1', 't1', undefined)
    assert.deepStrictEqual(back.messages.map(item => item.seq), [1, 2])
  })
  it('keeps the eight most recent threads', () => {
    const ids = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10']
    const last = ids.reduce((model, id) => openThread({ ...model, messages: [message(1)] }, id, id, undefined), threadViewInitial('t0', 't0'))
    assert.deepStrictEqual(openThread(last, 't1', 't1', undefined).messages, [])
    assert.strictEqual(openThread(last, 't3', 't3', undefined).messages.length, 1)
  })
  it('every open asks for a fresh messages watch, even of a thread shown before', () => {
    const first = threadViewInitial('t1', 't1')
    assert.notStrictEqual(openThread(openThread(first, 't2', 't2', undefined), 't1', 't1', undefined).opened, first.opened)
  })
})
```

Check (red): `pnpm exec vitest run apps/web/test/thread-view.test.ts` → the 3 new tests fail (`[]` vs `[1,2]`,
`opened` undefined), the 11 old ones pass. Save the output for the change description.

A2. System regression (red before) in `apps/web/test/live-streams.system.test.ts`, a second `it.effect` inside the same
`it.layer(...)` block, 60_000 timeout with the comment `// Justified: one dev process, Chromium and two scripted turns.`:

```ts
const twoTurns = JSON.stringify([{ text: ['First ', 'answer.'] }, { text: ['Second ', 'answer.'] }])
// The bug left the timeline empty for good: a bounded wait turns that hang into a failure.
const shows = (page: Page, text: string) => Effect.promise(() => page.locator('#messages', { hasText: text }).waitFor({ timeout: 5_000 }))
```
Flow: `openSession(twoTurns)`, `open(desktop)`; fill `#message-draft` `Alpha` + Enter, wait `First answer.` (timeout 0);
`first` = `[data-thread-panel]` attribute (as the existing test); click `#new-thread`; fill `Beta` + Enter, wait `Second
answer.`; `second` = the `[id^="select-"]` id that is not `select-${first}` (`evaluateAll(nodes => nodes.map(node => node.id))`).
Then quickly: click `#select-${first}` → `shows('First answer.')`; click `#select-${second}` → `shows('Second answer.')`;
click `#select-${first}` → `shows('First answer.')`. End with `assert.deepStrictEqual(pageErrors, [])`.
Check (red): `pnpm exec vitest run apps/web/test/live-streams.system.test.ts` → new test fails on a `shows` timeout.

A3. New `apps/web/src/web/views/recent-threads.ts`:

```ts
import { Message as ThreadMessageSchema } from '@maocode/threads/contracts'
import { Schema } from 'effect'

/** A thread this panel showed: drawn at once when the panel opens it again, while its watch catches up. */
export const RecentThread = Schema.Struct({
  threadId: Schema.String,
  messages: Schema.Array(ThreadMessageSchema),
  thumbs: Schema.Record(Schema.String, Schema.String),
})
type RecentThread = typeof RecentThread.Type

const kept = 8

/** `left` first (replacing its older copy), the `kept` most recent after it; a thread with nothing drawn is not kept. */
export const remember = (options: { readonly recent: ReadonlyArray<RecentThread>; readonly left: RecentThread }): ReadonlyArray<RecentThread> =>
  options.left.threadId === '' || options.left.messages.length === 0
    ? options.recent
    : [options.left, ...options.recent.filter(entry => entry.threadId !== options.left.threadId)].slice(0, kept)
```

A4. `thread-view.ts` edits (exact):
1. Import: `import { RecentThread, remember } from './recent-threads.ts'` next to `./attachments.ts`.
2. Model, after `thumbs` (L72):
   ```ts
     /** Threads this panel showed, newest first: a reopened one draws them at once (`recent-threads.ts`). */
     recent: Schema.Array(RecentThread),
     /** Bumped by every open: each open reads a fresh `messages.watch` (a kept one already spent its snapshot). */
     opened: Schema.Number,
   ```
3. `emptyModel` (L927): add `recent: [],` and `opened: 0,` after `thumbs: {},`.
4. `subscriptions.messages` (L422–437): dependency `{ threadId: Schema.String, opened: Schema.Number }`,
   `modelToDependencies: model => ({ threadId: model.threadId, opened: model.opened })`,
   `dependenciesToStream: ({ threadId, opened }) =>`, key `` `messages:${threadId}:${opened}` ``. Leave `agent`, `paste`,
   `lastRun` as they are (a tab-collection restart keeps `opened`, so WB5's reattach still holds).
5. `openThread` (L944) becomes a block body:
   ```ts
   export const openThread = (current: Model, threadId: string, title: string, choice: …unchanged…): Model => {
     const recent = remember({ recent: current.recent, left: { threadId: current.threadId, messages: current.messages, thumbs: current.thumbs } })
     const shown = recent.find(entry => entry.threadId === threadId)
     return {
       ...emptyModel,
       messages: shown?.messages ?? [],
       thumbs: shown?.thumbs ?? {},
       recent,
       opened: current.opened + 1,
       me: current.me,
       defaultAgent: current.defaultAgent,
       agent: choice ?? current.defaultAgent,
       threadId,
       title,
     }
   }
   ```
Check (green): A1 and A2 commands pass; `pnpm exec vitest run apps/web/test/kept-streams.test.ts
apps/web/test/live-tabs.system.test.ts` still pass.

A5. `apps/web/README.md` item 19 (L102), append one sentence: "A thread tab that opens another thread keeps the last 8 it
showed (`views/recent-threads.ts`) and draws a reopened one at once; each open reads a fresh `messages.watch` (keyed by an
open count), because a kept watch already spent its snapshot — `test/live-streams.system.test.ts` (A→B→A within the 5 s
grace showed an empty timeline, red before)." Do not touch the other session's hunk (README L19–25).

## 4. Chunk C — the bench proves both directions and cannot hang

`bench/perf-budgets-2026-11-25/thread-switch.ts`:
1. `SwitchOutcome`: add `drawnMs?: number` (marker in DOM) and `paintedMs?: number` (first rAF after: that frame painted);
   `ms` stays the second rAF (the budget metric, unchanged definition).
2. In the `page.evaluate` promise, replace the dead `if (performance.now() - start > 30_000) …` line with a real deadline,
   declared before `check`: `const deadline = setTimeout(() => { observer.disconnect(); resolve({ ok: false, reason: '10 s
   without the last message' }) }, 10_000)` (declare `const observer = new MutationObserver(...)` before it, call
   `observer.observe(...)` after `if (check()) return`; `clearTimeout(deadline)` inside the final rAF before `resolve`).
   In `check`: `const drawnMs = performance.now() - start`; in the first rAF `const paintedMs = performance.now() - start`;
   resolve `{ ok: true, ms, drawnMs, paintedMs, drawn: drawn() }`.
3. `drawn` counts `#messages > *` (the old `[data-part="message"]` never matches: always 0).
4. Record: rename `reopenByThread` to `byDirection: { toLong: perThread('long'), toShort: perThread('short') }`; `perThread`
   also gives `paintedMedianMs` and `drawnMedianMs` (keep the per-sample `ms` arrays; push `{ thread, ms, paintedMs,
   drawnMs }`). Add `budgetMs: 50` and `withinBudget: { toLong: medianMs < 50, toShort: medianMs < 50 }`.
5. After the JSON line, print `thread switch: to long <m> ms, to short <m> ms (budget 50 ms): PASS|FAIL` and set
   `process.exitCode = 1` on FAIL via `Effect.sync` (no `node:*` import).
6. Update the header comment: the two directions, the 10 s deadline, `drawnMs`/`paintedMs`.
Check (red on main@origin, before A): `node bench/perf-budgets-2026-11-25/thread-switch.ts 4 200` → dies with
`long switch failed: 10 s without the last message` in under 2 min (it hung before). After A merged into the executor
workspace (or on the lead's integration): PASS, both medians < 50.

## 5. Chunk B — windowed timeline (after A; same executor; long threads and phones)

B1. `apps/web/src/web/timeline.ts`, at the end:
```ts
/** Rows a thread draws at first; "Show earlier messages" adds as many again. */
export const timelinePage = 80
/** The last `shown` rows (the live step included, it is last) and how many earlier ones are hidden. */
export const windowItems = (options: { readonly items: ReadonlyArray<Item>; readonly shown: number }) => ({
  items: options.items.slice(Math.max(0, options.items.length - options.shown)),
  earlier: Math.max(0, options.items.length - options.shown),
})
```
Test first in `apps/web/test/timeline.test.ts`: 200 user messages → `timelineItems` → `windowItems({ items, shown:
timelinePage })` has 80 items, the last one is message 200's, `earlier === 120`; 10 messages → 10 items, `earlier === 0`.
B2. `thread-view.ts` (4 hunks, none in the other session's lines): Model `shown: Schema.Number` after `opened`;
`emptyModel` `shown: timelinePage` (so `openThread` resets it); Message union: `ShowedEarlier: {},` right after
`UpdatedDraft` (L77, far from the other session's tail); update case right after `UpdatedDraft` (L338):
`ShowedEarlier: () => ({ model: { ...model, shown: model.shown + timelinePage } }),`. `timelineView` (L782):
```ts
const timelineView = (model: Model, inputs: Inputs, h: HtmlBuilder<Message>): Html => {
  const visible = windowItems({ items: itemsOf(model), shown: model.shown })
  const earlier = visible.earlier === 0 ? [] : [
    h.keyed('div')('earlier', [h.Class(classes(styles.earlier, phoneTargets))], [
      Button.view({ label: 'Show earlier messages', style: ButtonStyles.secondarySm, onClick: Message.ShowedEarlier(), attributes: { button: [h.Id(scopedId('timeline-earlier'))] } }, h),
    ]),
  ]
  return h.div([h.Id(scopedId('messages')), h.Class(styles.timeline), h.Role('log'), h.AriaLabel('Conversation')],
    [...earlier, ...visible.items.map(item => itemView(model, item, inputs, h))])
}
```
and in `styles`, add `earlier: css.class({ display: 'flex', justifyContent: 'center' }),` as the **last** entry of the
object (not next to `timeline`, the other session added `errorRow` there). The scroll column is `column-reverse`
(thread-panel.ts L163), so older rows grow upward and the reader's position holds, also on iOS.
Test: in `thread-view.test.ts`, `ShowedEarlier` raises `shown` by `timelinePage`; `openThread` resets it.
Check: `pnpm exec vitest run apps/web/test/timeline.test.ts apps/web/test/thread-view.test.ts`; then
`node bench/perf-budgets-2026-11-25/thread-switch.ts 4 1000` → PASS and `drawn ≤ 81` (red without B: to-long ≈ 63 ms).

## 6. Done criteria (run once at the end, in the executor workspace)

1. `pnpm exec vitest run apps/web/test/thread-view.test.ts apps/web/test/timeline.test.ts apps/web/test/kept-streams.test.ts` → all pass.
2. `pnpm exec vitest run apps/web/test/live-streams.system.test.ts apps/web/test/live-tabs.system.test.ts` → all pass (alone, ~40 s each).
3. `uptime; node bench/perf-budgets-2026-11-25/thread-switch.ts 6 200` → `PASS`, both medians < 50; paste the JSON line
   and the load average into the change description (before: hang / 61–77 ms; after: expect ≈ 48–49 ms, painted ≈ 32).
4. With B: `node bench/perf-budgets-2026-11-25/thread-switch.ts 4 1000` → `PASS`.
5. `node --run typecheck`, `node --run lint` (ratchet + knip: export only what a test or module imports), `node --run fmt:check` → clean.

## 7. Traps

1. Load: the numbers are frame-quantized (≈ 16.7 ms steps). With load average > 10 rerun before believing a FAIL; record `uptime`.
2. The bench and the system tests boot `apps/web/src/dev.ts`; Vite's first dependency optimization may reload the page once
   (the bench retries; tests wait on `#connection[data-status="connected"]`).
3. Do not disable Foldkit DevTools or `freezeModel` to pass: the budget is measured on the dev app as before.
4. Two tabs on the same thread already share one kept queue (`messages:${id}:1` both), splitting deltas between them —
   pre-existing, not this task; report it, do not fix it here.
5. `ReceivedMessages` does not check `event.thread === model.threadId`; leave it (other session's lines), report it.
6. `node --run` forwards args only after `--`; run the bench with plain `node bench/...`.
7. No `as` casts, arrow functions, one object argument (`remember({ recent, left })`), no comments that restate code.
