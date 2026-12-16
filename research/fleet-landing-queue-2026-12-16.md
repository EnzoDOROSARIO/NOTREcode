# What should the fleet landing queue panel read like at 320 px and 1100 px?

Owner, 2026-12-16: "the fleet landing queue panel UI/UX really sucks, especially at low width". In a narrow side pane
each row's bookmark wrapped one character group per line (`l-`, `port`, `-`, `swee`, `p-`, `remo`, `te`), the 40-hex
pushed sha took the row, time/lane/host collapsed to `202… · l…`; in the wide view a pushed row read
`Pushed <full 40-char sha>` and a refused row showed raw `NOT_PUSHED … first={"task":"lint",…}` JSON. The panel was
asked to be rebuilt after the best merge-queue and build-queue screens, with the owner's `ask-rephrased`,
`replicate-best` and visual council steps.

## 1. Outside answers (ask-rephrased, two rounds)

Seats answered from knowledge only, outside the repository, with no mention of notrecode: Claude Opus 5.5, GPT 6.3
Astra and DeepSeek 4.1 Flash. The verbatim round-1 and round-2 transcripts stay outside the repository in
`/tmp/fleet-queue-research/{opus,astra,flash}-r{1,2}.out`.

1. **References named.** Opus: Zuul status page, GitHub merge queue, Buildkite builds list and job view,
   Graphite/Aviator merge queue. Astra: Buildkite (operational model), GitHub merge queue, Linear (dense rows, type
   hierarchy, restrained status colours), Vercel deployments (commit identity, relative time, failure summary linking
   to logs). Flash: GitHub merge queue, Buildkite build list, Sentry issue list (plain-word failure), Linear list.
2. **What to copy.** Three zones with counts (Landing now, Queued, Recent); one state-specific row with a fixed
   two-line skeleton; operational facts (elapsed, position, lane, host) never shrink while the branch takes the
   remaining width; a branch never wraps, and its distinguishing suffix is kept visible; a 7-8 character hash with the
   full hash copied on demand; relative time and a live elapsed timer with the absolute moment in the tooltip; raw
   payloads translated into gate + first failure in plain words, never JSON; an inline, bounded, scrollable log link;
   container queries instead of viewport breakpoints; colour paired with a glyph and a word.
3. **Round 2 against our default.** All three seats asked for middle truncation (or at least the suffix kept) rather
   than an end ellipsis; protect the verdict before facts; 7 characters displayed but the full 40 copied with inline
   confirmation; distinguish host failure from a gate refusal and never invent a gate when none ran; bound the opened
   log; tick elapsed time with tabular numerals; project the branch on focus/tap as well as hover.
4. **Dropped from round 1.** Opus's lane track header and Flash's p50 elapsed bar (no recorded baseline exposed, and
   both add a second system to the panel); Astra's "keep the last refusal until acknowledged" (new persisted UI
   state); Opus's copy-on-hover-only (phones have no hover; the copy stays visible with a 44 px touch seat); the
   show-more control on Recent (Recent is already bounded to 8).

## 2. References

1. **GitHub merge queue view.** Official docs image from
   [Merging a pull request with a merge queue](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue),
   kept in the repository as `apps/web/artifacts/landing-fleet-queue/reference-github-merge-queue-view.png`: position
   in the queue, a calm ordered list of entries, a clear removal/refusal reason, one right-hand status column.
2. **Graphite merge queue.** [Graphite docs — Merge Queue](https://graphite.dev/docs/merge-queue) with its product
   capture (`mintcdn.com/graphite-58cc94ce/.../24270600-1688786414-mq-updated.png`, downloaded outside the repository
   to the council round folder): the queue and its stack/PR cards show state, position, checks and the failing check
   first, with the full gate output behind a detail link.
3. **Buildkite queues and builds.** [Queues overview](https://buildkite.com/docs/agent/v3/queues) and the builds
   list _(recall)_: agent/host identity, elapsed timer, parallel lanes and a direct jump to the failing job's log.
4. **Mergify merge queue.** [Merge Queue](https://docs.mergify.com/merge-queue/): the queue status on a PR says what
   happened (failed check, batch position, the new test run), with the queue page showing batches and their state
   _(recall for the visual layout)_.
5. **Zuul status page** _(recall)_: speculative gating queue with order, per-job progress and the failing job
   highlighted — not copied because its dense job grid does not fit a 320 px dock.

| Element                      | Best reference            | notrecode before                                                    | Verdict                                                                           |
| ---------------------------- | ------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Queue order and groups       | Zuul / GitHub merge queue | Landing now / Queued / Recent with counts                           | keep; no new grouping                                                             |
| Branch name at 320 px        | Linear / GitHub           | wrapped one character group per line (`overflow-wrap: anywhere`)    | copy: one nowrap line, middle clip with the suffix visible, full name in `title`  |
| Verdict column               | GitHub merge queue        | right-hand word, but full 40-char sha and refusal caret widened it  | copy: one word + glyph, `flex: none`, never crushed by facts                      |
| Running row facts            | Buildkite                 | lane + host, host hidden on phone, no elapsed                       | copy: `lane n · host · elapsed`, live tick while running, host always shown       |
| Pushed row                   | Vercel deployments        | `Pushed <full 40-char sha>` took the whole row                      | copy: short 7-char sha + Copy (full 40 copied, `Copied` confirmation) + gate time |
| Stamp                        | Vercel / Linear           | raw ledger stamp, truncated to `202…`                               | copy: relative age (`5m ago`) with the ledger's timestamp in `title`              |
| Refusal reason               | Sentry issue list         | raw `NOT_PUSHED … first={"task":…}` JSON on lint refusals           | copy: `<gate> failed — <first failure>` in plain words, whole first red on open   |
| Refusal log                  | Buildkite / Graphite      | no way to open the gate log from the panel                          | adapt: `Log` control opens the refused note + failing gate log in place           |
| Host failure vs gate refusal | Buildkite                 | same red glyph and word (`Refused`)                                 | copy: own `Host failed` word; never paints a gate on a host failure               |
| Responsive layout            | Linear / GitHub           | viewport `phone` media queries; a 320 px dock hit the 390 px layout | copy: container queries (`paneNarrow`, `paneCompact`, `paneTight`) on the panel   |
| Copy on hover only           | -                         | -                                                                   | skip: touch targets stay visible and 44 px                                        |
| Lane track header            | Zuul                      | -                                                                   | skip: second system, no failure-cluster history exposed                           |

What none of the references do that notrecode needs: the queue is read from plain host files that this machine may not
own the consumer of, and every refused line already leaves a note and a gate log on the host; the panel must reach
that log through an operation (`landing.log`) rather than a URL.

## 3. What was built

1. **Server-side plain words.** `landing-fleet.ts` decodes a refusal's `first={…}` task record with Effect Schema,
   falls back to the cut-short fragment the ledger keeps at 300 characters, strips ANSI and code frames and returns the
   rule or format line as `firstRed` — so both `landing.queue` and `landing.history` answer `effect-antislop(…): Put a
   blank line…` instead of the raw JSON, for the CLI, tools and the panel alike.
2. **`landing.log`** (`plugins/integration-queue/src/landing-log.ts`): reads `<ledger dir>/refused/<bookmark>.txt`,
   takes the `gate log:` directory it names (only a `gate-logs` folder whose basename ends with `-<bookmark>`), and
   returns the note, the directory and up to eight `.log` files, the failed gate's `<gate>.log` first, each cut to its
   last 4 000 characters. Exposed on the UI audience like `landing.fleetSetup`.
3. **The panel** (`plugins/integration-queue/src/ui/landing-fleet.ts`), on top of the setup form from `l-fleet-setup-2fc1`:
   - the panel is an inline-size container; rows ask the pane, not the window (`paneNarrow`/`paneTight` drop the
     24 px indent on facts and the check line, so 320 px spends its width on data);
   - the bookmark is one nowrap line with middle truncation after 28 characters and the full name in `title`;
   - each row has a headline (glyph, bookmark, one-word verdict) and a facts line: running shows
     `lane 1 · host · 4m 05s` (ticks on `wallSeconds` while any row runs), queued/refused show the relative age with
     the ledger stamp in `title`, pushed shows the relative age, gate time, and a 7-character sha with a `Copy` button
     that copies the full 40 and confirms `Copied`;
   - a refused row keeps `gate failed — assertion` inline, opens the full first red in place, and has a `Log` control
     that loads `landing.log` into a bounded, scrollable monospace block; a host failure says `Host failed` with the
     host's own words; raw `NOT_PUSHED … first={` payloads never render;
   - the setup form, header, counts, Refresh and two-instance fold state are unchanged; no page layout or shell
     component is touched (the change is the panel's own styling and rows only).

## 4. Visual council

Every round ran outside the repository (`/tmp/fleet-queue-ui/council/r1…r7`): Claude Opus 5.5, GPT 6.3 Astra and
DeepSeek 4.1 Flash on two OpenCode Go accounts, each given the candidate captures at 320 and 1100 px plus the GitHub
and Graphite reference pictures. `node --run council:check` counted the rounds whose manifests were recorded:

| Round | Change judged                                       | Opus | Astra | Flash mathias | Flash alex  | Median |
| ----- | --------------------------------------------------- | ---- | ----- | ------------- | ----------- | ------ |
| 1     | first capture                                       | 4    | 6     | 6             | 6.5         | 6      |
| 2     | tall captures with Recent/log visible               | 6    | 6     | 6             | failed seat | 6      |
| 3     | row facts after fixes                               | 6.5  | 6.5   | failed        | failed      | n/a    |
| 4     | closed summary, copy, log                           | 7    | 7.5   | 7             | 7.5         | 7.25   |
| 5     | open tint, uniform time, log wrap attempt           | 6.5  | 7     | 7             | 6.5         | 6.75   |
| 6     | log back to wrapping, summary hidden while Log open | 6.5  | 7     | 7             | 7.5         | 7      |
| 7     | merged Landing panel with Threads/Fleet filter      | 7.5  | 7     | 7.5           | 7           | 7.25   |

What the seats moved, round over round: long bookmark one line with its suffix visible (1,2); short sha + full copy
confirm (2); plain-word refusal with gate + first red (2,3); hidden raw payload (2); relative time and live lane/host/
elapsed (2,3); 2-line closed failure summary (4); log block bounded + readable JSON detail (5,6); meta moved off the
headline at 320 px so names keep their width (5,6); faded separator dots kept with the fact they separate (5,6); uniform
relative ages and distinct Pushed / Host failed colours (5,6); the open row tinted and its summary hidden while its log
is open (6); the copy command prefilled on the setup form and error hint (owner addition 2).

Remaining gaps, deliberate or deferred:

1. **Desktop ears 7–7.5**: the list stays one column at 1100 px (the panel page lane is 880 px), so right-aligned age/
   position/verdict sit far from the name. A column table does not fit 320 px and would be a second layout; the unified
   list slice replaces it once fleet rows read from the same store.
2. **320 px code frames**: the opened log soft-wraps mid-token (`pre-wrap`) to keep every line reachable without a
   hidden horizontal scrollbar (council 6–7 flagged the clipped non-wrapping version as lost content); a log viewer
   with hanging indents is follow-up.
3. **Typography**: metadata uses the shared `xs` mono token and muted roles; contrast was raised (`fg-muted`, log
   `fg`) without introducing a new type size outside the design scale.
4. **Old Fleet alias filter**: saved layouts and tabs naming `integration-queue-fleet` open the one panel (redirect
   works); they land on the default Threads filter instead of Fleet until layout alias migration writes the source
   param (council merge round 2 flagged it; recorded as follow-up).

## 5. One Landing panel (owner addition: “shouldn’t we merge the two panels?”)

`ask-rephrased`, neutral description of the two panels and the one-landing-path decision, answers kept outside the repo
(`/tmp/fleet-queue-research/merge`):

1. **Opus**: yes, one panel; one list grouped by state (Running → Waiting → Parked → Done folded) with a source chip
   per row, filter All / Threads / Fleet only when both sources exist, filter and expanded row in the URL; keep the
   existing Landing panel id and alias the old Fleet id to open Fleet; on a 320 px dock one-line rows that expand.
2. **Astra**: merge into one Landing queue panel, group by state, source chip, default All, filter in URL, keep
   existing id, alias legacy fleet id, dedupe saved layouts, render actions by capability.
3. **Flash**: one panel, one list grouped by state with source chips, no tabs/stacked sections, filter in URL; keep
   the stable id as canonical and old ids as aliases; capability-driven actions.
4. **Round 2 on the default slice** (Opus 7, Astra 9, Flash 6): Opus asked the alias to select Fleet, counts in the
   segments and the key renamed `source`; Flash asked All to be the default; Astra said preserve source intent and
   keep instance ids. All three deferred unified rows/state groups until the fleet files are backed by the plugin’s
   single landing store (matching `plans/work/one-landing-path.md`, which unifies the store in R3/R4).

**Decision**: one panel kind id `integration-queue` (“Landing queue”). The panel carries a source filter in its own URL
state (`p.integration-queue.<panel>.section`: `threads` or `fleet`), so the fleet queue is a filter of the one panel,
links/reloads keep the view and two panels keep independent filters. Each source keeps its own row anatomy for now
(thread rows with steps/cancel/retry/reorder/gate log; fleet rows compact with lane/host/elapsed/verdict/log) because
one reads durable runs and the other two read-only host files. The old Fleet panel id is an alias of this kind in the
panel registry (`PanelKind.aliases`, resolved by the layout registry and `declaredTitle`), so saved layouts, open tabs,
palette calls and links naming `integration-queue-fleet` open the one panel instead of the “No plugin provides”
placeholder. The filter bar uses the shared `PanelParts.segmented` control; no helper copy. Unified rows, source chips,
All/Threads/Fleet counts and alias→Fleet selection are the follow-up on top of the store unification.

## 6. Setup form copy control (owner addition)

The setup form and the configured-but-unreadable error hint now show the exact CLI line
`notre config set integration-queue.fleet '{"queue":…,"ledger":…}'` prefilled with the form’s current paths (the
server’s placeholder paths before any value) and a copy button drawn with the shared `Button` + `iconMasks.copy/check`

- ghost button pattern the Health and message copy controls use; a copy confirms by swapping the glyph for a check and
  the tip to `Copied`. Typing in either field updates the command before copying.
