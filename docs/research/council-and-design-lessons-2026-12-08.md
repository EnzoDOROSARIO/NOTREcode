# What our councils taught us: method, seat biases, blind vs normal, and the design lessons (2026-12-08)

Owner, 2026-12-08: "Search and inspect every council we've had: valuable learnings, recurring opinions or advice, ways
to improve the council itself, and whether council vs blind council actually makes a difference and which is
recommended for which use case", and "look at every design/UI/UX/layout talk, advice and learning we've had from Opus
(and the councils), find what's valuable or recurring, and version it so it becomes our defaults again."

Sources read: every `docs/research/*.md` that mentions a council (verbatim seat folders included), the four
council skills, `apps/web/DESIGN.md`, the web-ux lead's queue log (`lead-tools/queue.md`, outside the repository),
the r76 sync helper's seat outputs (`agent-web-ux-r76-sync/.tmp/r76/seats/`, outside the repository) and the memory of
past threads. Scores are our side's, out of 10. "Held" means the advice landed and nothing reworked it since
(_unverified_ beyond that); "reversed" means a later round, the owner or the lead undid it.

## 1. Every council found

### Visual councils (`replicate-best` §5)

| Date  | Subject                                                                     | Seats that scored                         |      Rounds | Median (last)                         | Outcome                                     | Held?                                                                                   |
| ----- | --------------------------------------------------------------------------- | ----------------------------------------- | ----------: | ------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------- |
| 12-06 | [Chat typography](chat-typography-2026-12-06.md)                            | Sol, Opus (Flash: no images)              |           3 | 7.8 / 7.75 (parity with DSH, the ask) | landed                                      | held: Geist, DSH prose sizes in DESIGN.md                                               |
| 12-06 | [Code comments](code-comments-2026-12-06.md)                                | Sol, Opus                                 |  3 (1 void) | 8.05 / 7.6                            | landed                                      | held                                                                                    |
| 12-06 | [Comment popover](comment-popover-2026-12-06.md)                            | Sol, Opus                                 |           4 | 7.85 / 7.5                            | landed                                      | held: resolved folds to one line                                                        |
| 12-06 | [Press feedback, replay dock (r43)](r43-ui-council-2026-12-06.md)           | Opus alone (Sol limit, Flash quota)       |           3 | replay 6, press 3 → 6                 | landed on the owner's no-scale decision     | held: DESIGN.md Motion 2 (fill shift, no scale)                                         |
| 12-06 | [Share and presence (r44)](r44-share-2026-12-06.md)                         | Sol, Opus                                 |           3 | 8 (Sol 8 ×3, Opus 7 → 8)              | landed                                      | held                                                                                    |
| 12-06 | [Thread header and footer](thread-header-footer-2026-12-06.md)              | Opus, Sol, GPT-6 Luna (r3)                |           3 | 8                                     | landed                                      | partly reversed: the owner kept the model chip the council moved                        |
| 12-06 | [Thread media timeline](thread-media-timeline-2026-12-06.md)                | Opus (r1–5), Sol (r5)                     |           5 | 6.5                                   | owner decides                               | under the bar                                                                           |
| 12-06 | [Agents panel and picker (r51)](agents-profiles-2026-12-06.md)              | Opus, Sol, Flash                          |           2 | 8 (fallback menu 7)                   | landed                                      | held                                                                                    |
| 12-07 | [Files panel (r49)](files-panel-r49-2026-12-06.md)                          | Opus, Sol (Flash text-only)               |           1 | 8.0–8.75                              | landed                                      | held; weak references (tutorial screenshots) flattered p2, p4, p5                       |
| 12-07 | [Land board (r50)](land-board-2026-12-06.md)                                | Sol, Flash, Opus                          |           1 | 9 / 8                                 | landed                                      | held; DSH phone reference weak (all seats)                                              |
| 12-07 | [Timeline density, older pages, presence (r52)](r52-timeline-2026-12-07.md) | Opus, Sol, Flash (text-only descriptions) |           3 | 8 / 7 / 7.5                           | landed                                      | references drawn from recall, pairs only partly blind                                   |
| 12-07 | [AI account cards (r57)](r57-ai-account-cards-2026-12-07.md)                | Opus, Sol, Flash                          |  3 (1 void) | 7.45                                  | landed on the lead's call                   | the usage-dashboard ask became its own feature                                          |
| 12-07 | [Review panel, context cards (r54)](review-context-header-2026-12-07.md)    | Opus, Sol (r1 failed), Flash              |           3 | 7.5 / 8.5 / 8.4                       | landed                                      | held: the top ask (syntax colour) took Review 1280 from 7.5 to **8.5** in the r57 rerun |
| 12-07 | [Settings save target](settings-save-target-2026-12-07.md)                  | Sol, Opus (Flash: script took no images)  |           4 | 7.75 max                              | owner exception (portability picker)        | held                                                                                    |
| 12-07 | [Profile compare](profile-compare-2026-12-07.md)                            | Sol, Opus, Flash                          |           2 | 8                                     | landed                                      | held                                                                                    |
| 12-07 | [Settings width](settings-width-2026-12-07.md)                              | Sol, Flash, Opus                          |           3 | 7.8                                   | owner exception                             | held: controls at the row's end, 72ch descriptions                                      |
| 12-07 | [Discover card size](discover-card-size-2026-12-07.md)                      | Flash, Sol (no Opus)                      |  5 (1 void) | 6.25–7.25                             | pulled from the queue, then owner exception | **reversed by the seats themselves**: round 5 asked for round 1's design                |
| 12-07 | [Discover filters](discover-filters-2026-12-07.md)                          | Flash mathias, Flash alex (one provider)  |           1 | 8.25                                  | landed                                      | not a council: one model twice                                                          |
| 12-07 | [DSH live view](dsh-live-view-2026-12-07.md)                                | Sol, Flash, Opus                          |  7 (2 void) | 8.0 / 8.0                             | landed                                      | held                                                                                    |
| 12-07 | [Agent routes, harnesses](agent-routes-and-harnesses-2026-12-07.md)         | Opus, Sol (r1 failed), Flash              |           5 | routes 8.5 / 8; harnesses 7 / 6.5     | routes landed; harnesses owner exception    | held                                                                                    |
| 12-07 | [Config history](config-history-2026-12-07.md)                              | Opus (Claude A), Sol (from r6), Flash     |           7 | 8                                     | landed                                      | held                                                                                    |
| 12-07 | [Memory review](memory-review-2026-12-07.md)                                | Opus, Sol, Flash                          | 6 (1 stale) | 8                                     | landed                                      | held                                                                                    |
| 12-07 | Live group, tool faces, inspect (r70-ui, queue log 12:54)                   | three seats                               |           ? | 8 / 8, 8 / 8, 9 / 8                   | landed                                      | ?                                                                                       |
| 12-07 | Work panel (r77, queue log 17:40)                                           | three seats                               |           ? | 8                                     | landed                                      | ?                                                                                       |
| 12-07 | Settings › Devices island B (r81, queue log 19:43)                          | three seats                               |           5 | 7                                     | owner exception                             | ?                                                                                       |

### Design and decision councils (`ask-council`, text)

| Date  | Subject                                                                                            | Seats                    | Rounds | Scores (last)                  | Outcome                                                     |
| ----- | -------------------------------------------------------------------------------------------------- | ------------------------ | -----: | ------------------------------ | ----------------------------------------------------------- |
| 12-06 | [UI font](base-controls-2026-12-06.md)                                                             | Opus, Sol, Flash         |      1 | 3/3 for Geist                  | landed; both round-1 first picks (Inter) lost to DSH parity |
| 12-06 | [MCP servers popover](mcp-servers-composer-2026-12-06.md)                                          | Opus, Sol, Flash         |      1 | C 7.5 (Opus)                   | built C with Opus's cut line                                |
| 12-06 | [Small add-flows](small-add-flows-2026-12-06.md)                                                   | Sol, Flash (Opus silent) |      1 | agreed with the lead's default | popover from the chip, no dimmed backdrop                   |
| 12-06 | [First run](setup-first-run-r37-2026-12-06.md), [second pass](setup-second-pass-r37-2026-12-06.md) | Sol 9, Flash 8 (no Opus) |      1 | 8.5                            | "no global default-model step" left to the owner            |
| 12-06 | [Context column](context-column-2026-12-06.md)                                                     | Sol 7.5, Opus, Flash     |      2 | ~7.5                           | built                                                       |
| 12-06 | [Multiplayer](multiplayer-web-2026-12-06.md)                                                       | Opus 7, Sol 8, Flash 7   |      2 | 7                              | approval binding moved ahead of comments (all three)        |
| 12-06 | [Memory hygiene](memory-hygiene-2026-12-06.md)                                                     | Opus, Sol, Flash         |      3 | 7 → 8 (all)                    | built                                                       |
| 12-06 | [Work hierarchy](work-hierarchy-2026-12-06.md)                                                     | Opus, Sol, Flash         |      3 | 7 → 8.5 (all)                  | built                                                       |
| 12-06 | [Thread replay](thread-replay-2026-12-06.md)                                                       | Opus 8, Sol 8, Flash 7   |      2 | 8                              | built                                                       |
| 12-06 | [CLI core split](cli-core-split-2026-12-06.md)                                                     | Sol, Opus, Flash         |      2 | ranked findings, no median     | plan rows                                                   |
| 12-06 | [Agent names, config save](agent-names-and-config-save-2026-12-06.md)                              | three seats              |      2 | —                              | plan rows                                                   |
| 12-06 | [Share approvals](share-approvals-2026-12-06.md) (round 40)                                        | Opus alone               |      1 | 7 confidence                   | "one opinion, not a verdict"                                |
| 12-07 | [Chat bridge routing](chat-bridge-routing-2026-12-07.md)                                           | Opus, Sol, Flash         |      2 | 7 / 7 / 7                      | no bot-wide lock                                            |
| 12-07 | [Progressive takeover](progressive-takeover-2026-12-07.md)                                         | Opus, Sol, Flash         |      2 | 7 / 7 / 6                      | keeper built after the owner's call                         |
| 12-07 | [Unit test speed](unit-test-speed-2026-12-07.md)                                                   | Opus, Sol, Flash         |      2 | 7 / 8 / 8                      | mocks stay banned (all three); owner decides                |
| 12-07 | [Workstream backends](workstream-backends-2026-12-07.md)                                           | Opus, Sol, Flash         |      2 | 7 / 8 / 8                      | Markdown is the source, trackers are projections            |
| 12-07 | [Vision for blind models](vision-for-blind-models-2026-12-07.md)                                   | Opus, Sol, Flash         |      2 | 8 / 8 / 8                      | `vision.look`; found Flash was never shown the pictures     |
| 12-07 | [Landing batches](landing-batch-council-2026-12-07.md)                                             | Sol, Flash               |      1 | —                              | batch policy                                                |
| 12-07 | Sync engine, knowledge rounds (r76, `seats/c1–c3`)                                                 | Opus, Sol, Flash, Vibe   |      3 | 6–6.5 → 7–7.5 → **8**          | see blind below                                             |

### Blind councils (`blind-council`)

| Date  | Subject                                                         | Seats                            | Rounds | Medians                                          | Outcome                                                                                                                                                      |
| ----- | --------------------------------------------------------------- | -------------------------------- | ------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 12-06 | [Six questions about notrecode](blind-council-2026-12-06.md)    | Sol, Opus, Flash (4 of 6 failed) | 1 each | 6.25, 6.75, 5, 5.5, 6.25, 6.25                   | folded into six plans; found VISION 1.30 marked ○ while built, which started [plan-truth-check](../../plans/work/plan-truth-check.md)                        |
| 12-07 | Sync engine design on the code snapshot (r76, `seats/blind1–7`) | Sol, Opus, Flash, Vibe           | 7      | **5** → 5.5 → 4.5–5 → 6.25 → 6.25 → 6.75 → 7.125 | held slices B2–B4 for four design revisions; named stale A→B→A edits, power-loss on a committed `sending` row, edge wiring the knowledge rounds never raised |

## 2. Recurring advice, per seat

1. **Claude Opus** asks for the structural fix and scores what lies around the change: the tab strip, the Settings page
   header, the turn rail over the text, phone chrome, a second people control beside Share (r52, dsh-live, settings
   width, harnesses, memory review, config history). It is the seat that asks for a bottom sheet, a full-height detail
   pane, avatars and edit-in-place. Its fixes are the most often right (it caught "Workspace repeats Folder", "the step
   twice", "Token usage labels with no values" in the header council) and the least often in scope.
2. **GPT Sol** asks for alignment and one consistent grid: controls in one right-hand column, the full selected row
   highlighted, matching control heights (32 px field next to a 32 px button), the count on the action, a fixed action
   column. It also writes the rule behind the fix ("each item registers id, placement, condition, priority").
3. **DeepSeek Flash** asks for the metadata row: move side labels onto a quieter second line, show counts, add
   marketplace-style facts. It agrees with the lead's default more than the others do, and when it reads a description
   instead of pixels it scores the description (8.5–9 on every r52 item).
4. **All three, across councils**: one home per fact (§5.1), content above the phone fold, no empty boxes, fold what is
   decided, colour on the content (syntax in diffs, status glyphs, tool faces) rather than the chrome. In decision
   councils: no mocks, Markdown as the source with projections, binding approvals to request and arguments, no global
   locks where routing works.

## 3. Seat biases

| Seat            | Visual scores of our side (latest rounds)                                                                                                                      | Bias                                                                                                                                                                                                         | Correction                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Claude Opus     | 4–8.5, typically 6–7.5; lowest or tied-lowest in 17 of the 20 documented visual councils it sat (not in config history, the r57 Review rerun, AI cards pair 3) | strict, and penalises shared chrome outside the change; the median's floor                                                                                                                                   | crop captures to the change; ask for an "outside this change" list scored separately |
| GPT Sol         | 7–9, sticky at 8 (r44: 8, 8, 8; save target: 8 ×4)                                                                                                             | lenient and flat: an 8 from Sol moves less than any other seat's number; `codex exec` in a checkout reads the repository and named the product (Discover r2, r4, r5)                                         | run from a folder outside the repository; never let Sol alone carry the 8            |
| DeepSeek Flash  | 4–9, the widest swing; 8.5 → 7 → 6 on an unchanged pair (Discover)                                                                                             | text-only until 12-07: `flash-seat.sh` sent the prompt without the pictures, so every score before `--image` was of a description; with five images it spent its budget and answered nothing (dsh-live r2–4) | count it only with `.saw` written; at most four pictures per call                    |
| Decision rounds | round 2 "our default" scored 7 by almost every seat; round 3 "folded" 8–8.5 by every seat                                                                      | the score measures how much of the seats' own advice was folded in, not the design                                                                                                                           | read a decision council's findings, not its score                                    |

## 4. Method failures

| Failure                                   | Where it happened                                                                                                                                                | Rounds lost |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------: |
| A seat never saw the pictures             | Flash in chat typography, code comments, comment popover, files panel, r52, settings save target (text only, or a script that took no images)                    |  6 councils |
| The prompt was eaten by the image flags   | Sol in agent routes, memory review, review panel round 1 (`codex exec -i` before the prompt, or the prompt taken as an image)                                    |           3 |
| A stale or wrong capture                  | r57 round 1 (moved working copy), memory review r4 (the writer kept a PNG under 0.1 % changed), Discover r5, dsh-live r4 (no rows yet) and r6 (unpainted thread) |           5 |
| A broken capture or reference             | code comments r1 (black crop), chat typography r1–2 (the reference's mono font never loaded)                                                                     |           3 |
| A weak or recalled reference              | files panel (tutorial screenshots), land board (DSH's phone Land menu), r52 and media viewer (recall, no capture)                                                |   flattered |
| Device pixel ratio mismatch               | r57 phone popover at DPR 1 against a DPR 2 reference: the seats read ours as small                                                                               |      biased |
| Empty or preamble answers read as nothing | blind 12-06: Flash 4 of 6; config history r7; dsh-live r2–4                                                                                                      |     retried |
| Quota and depth                           | r43 and the media timeline (Opus alone), Discover (no Opus), share approvals, small add-flows; seats out of quota on 12-06 afternoon                             |        many |
| One provider called a council             | Discover filters (two Flash accounts)                                                                                                                            |           1 |
| Asks reverse after four rounds            | Discover r5 asked for r1's design; settings save target r4 scored lower than r3                                                                                  |          2+ |
| The sandbox or app chrome in the capture  | Review 1280 carried the scene viewer's rail and "Back to scenes" chip, penalised in rounds 1–2                                                                   |           2 |

## 5. Design lessons that recur

Each of these was asked by at least two seats in at least two councils, or by the owner.

1. **One home per fact.** The same fact twice is the most frequent single fix: the plan step twice and "2 to land" twice
   (header), Workspace repeating Folder (header), two search fields on the Settings phone page (settings width, all
   three seats), "General" as a group and its first row, the idle "N changes to review" line under a counted header
   (memory review), a card restating its page. DESIGN.md principle 10 covered titles; it now covers every fact.
2. **On a phone, the results start above the fold.** Search, segments, a layout row, a note and chips stacked above the
   list pushed Discover's first result to 470 px; Linear's Display menu brought it to 245 px. The tab strip plus status
   footer plus two bars is what Opus marks down in every phone capture.
3. **No empty box, no label without a value.** dsh-live's empty Context column, Token usage labels with no values,
   media slivers, an "Unknown" chip: each scored as broken until it was filled or hidden (DESIGN.md "Unknown is not
   empty" already has the read states; the layout part is new).
4. **One line per row, the rest folds.** Meta never wraps: ellipsis with the full value in the tip, controls end on
   the row's right edge, descriptions cap at 72ch, decided and resolved items fold to one line with a way back (config
   history R5, settings width, comment popover, memory review).
5. **Colour and shape belong to the content.** Syntax colour in diffs (7.5 → 8.5), a status glyph per tree row, typed
   file icons, tool faces, a model glyph: the chrome stays quiet, the agent's work carries the colour (DESIGN.md
   "Quiet chrome, rich content", now with the council's evidence).
6. **The action says what it does.** "Send 2", "to" before a destination picker, "Reverted <key> to <value>", "Now 500"
   instead of a bare Revert, Restore instead of Unarchive.
7. **Small radii, sentence case, two weights.** The owner's round 11 and round 40 ("this border radius looks horribly
   cheap") and the seats' "no pill shapes" are checked by `apps/web/test/control-radius.test.ts`; sentence case and
   weights by the new `apps/web/test/sentence-case-guard.test.ts`, which found 13 uppercase labels and one 700 weight.
8. **Press is a fill, not a scale; nothing animates from a key.** Kept from r43 and the owner (DESIGN.md Motion).
9. **One grid system per view.** Mixed card geometry scored lowest whichever way it was drawn (Discover medium grid
   5.5–6.5); a plugin with no screenshot is a compact icon card, not an empty 16:9 frame.

## 6. Blind vs normal: does it change the verdict?

1. **On a design that will be built into existing code, yes.** The sync engine design reached 8 from every seat after
   three knowledge rounds ("answer from knowledge only", the design described), while the same design read against a
   "Harness X" snapshot of the code scored 5 and needed seven rounds and four revisions to reach 7.1. The blind seats
   found defects the knowledge seats could not see because they never opened the code: an A→B→A edit leaving a stale
   send queued, a committed row lost to WAL on power loss, edge wiring missing. The queue held slices B2–B4 on the
   blind score, not the council's.
2. **On "how good is notrecode at X", blind is the only honest read.** The 12-06 blind council scored 5–6.75 where our own
   plans told a better story, and found plans out of date with main.
3. **On a screen, blinding the sides matters less than the pictures.** Shuffled A/B pairs and labelled main | after |
   reference sheets landed at the same medians (r44 and the header council were labelled; r49 and r50 shuffled). What
   moved visual verdicts was whether each seat saw real, fresh pixels of a real reference. Sol in a checkout is never
   blind: run it from outside the repository.
4. **Decision councils converge by construction.** Rounds 2 and 3 score 7 then 8 because the seats grade their own
   folded advice; use the findings and the references, not the number.

### Which council for which question

| Question                                                                  | Council                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Which option, which product to copy, before anything is built             | `ask-rephrased` round 1, then `ask-council` round 2 on our default; read findings, not scores     |
| A new or redesigned screen, before it lands                               | `replicate-best` §5 visual council: Opus plus two other providers, real pictures, `council:check` |
| A design that touches storage, protocols, concurrency or existing modules | `blind-council` on the snapshot plus the design text, repeated per revision until ≥ 7             |
| How notrecode compares from outside (composability, theming, UI quality)  | `blind-council`, one question per run                                                             |
| A diff or a plan already written                                          | `ask-council` with read access to the diff                                                        |
| A small, reversible choice                                                | none: the lead decides and records it                                                             |

## 7. Versioned

1. [ask-council](../../.agents/skills/ask-council/SKILL.md): the which-council table, the seat biases, "read findings
   not scores" for decision rounds, `council:check`.
2. [replicate-best](../../.agents/skills/replicate-best/SKILL.md) §5: pixels or no vote, Opus mandatory, captures
   checked before a round, crop to the change, the `MEDIAN <n>` line, stop after three rounds whose asks reverse.
3. [blind-council](../../.agents/skills/blind-council/SKILL.md): blind a design before building it on existing code;
   Sol outside the checkout.
4. [DESIGN.md](../../apps/web/DESIGN.md): one home per fact, results above the phone fold, no empty box, one line per
   row, one grid per view.
5. Checks: `node --run council:check` ([tooling/council](../../tooling/council/round.ts)) and
   [sentence-case-guard.test.ts](../../apps/web/test/sentence-case-guard.test.ts).

Not promoted: account rules and quota notes (they change weekly and live in the lead's helper rules), per-round fixes
specific to one screen, the seats' asks that the owner overrode.
