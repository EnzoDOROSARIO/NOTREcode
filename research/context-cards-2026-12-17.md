# How should the thread's Context column cards read, and how wide may the column grow? (2026-12-17)

Owner ask (2026-12-17), on the thread's right Context column (cards Subagents, Automations, Changes, Where): the
column's resize handle stops too narrow; let it grow to about half the viewport, or the room left minus a minimum for
the conversation, kept per device, double-click still resetting it. And the cards' UI and UX can all be improved:
truncated subagent titles and a cut "Running · Ru…" that repeats the dot, the model name taking more room than the
title, an automation's long prompt wrapped beside Run now and Cancel, "To land 0 into main" and "Files 811" with no
meaning, the Where card's two rows plus an orphan Open in editor, inconsistent row heights and paddings, and the
section headers' counts.

Status: `BUILT` in the revisions named in §5. Before/after captures at 360 and 560 px column widths stay in the round
folder outside the repository.

## 1. What was wrong, with its cause

| Complaint                                    | Cause                                                                                                                                                                   |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The edge stops at 520 px                     | A fixed `{ min: 240, max: 520 }` in `apps/web/src/web/shell/context-column-state.ts` and `max: 520` on the column's handle                                               |
| "Files 811" beside "To land 0"               | `jj diff --from <base> --to @` (`plugins/workspace/src/vcs-jj.ts`): a workspace whose base moved on counted every file the base changed since as its own                 |
| "To land 0 into main"                        | The fact's template fills with `0`; a fact had no test to hide it                                                                                                       |
| "Running · Ru…", model wider than the title  | The subagent row's one line: name capped at 60 %, then "Running · <step>", then the model in its own column, in a 320 px column                                           |
| Prompt wrapped beside Run now and Cancel     | Row actions drawn as two text buttons beside the row's words                                                                                                            |
| Open in editor alone under the Where card    | Every card action went to the footer                                                                                                                                    |
| Row heights and sizes differ between cards   | Generic rows at the extra-small size, facts and subagent rows at the small one; subagent rows on a 14 px mark column, generic rows on 12 px                              |
| "Automations · 1 automation"                 | The summary repeated the card's noun                                                                                                                                    |

## 2. References (ask-rephrased round 1, knowledge only)

The need was sent as a neutral description (no names, no screenshots) to Claude Opus 5.5, GPT 6.3 Astra and DeepSeek
4.1 Flash. All three named the same family: Linear's issue sidebar, GitHub's pull request sidebar and merge box, the Zed
and Cursor agent panels, Raycast's list items _(recall, no capture)_.

| Element               | Best reference                         | Before                                    | Verdict                                                                                                  |
| --------------------- | -------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Row rhythm            | Linear's property rows                 | Three sizes, two mark columns             | Copy: one 28 px line, small text, detail a step smaller, 12 px mark column, 28 px text edge              |
| Subagent row          | Zed's agent panel, Raycast accessories | One cut line                              | Adapt: name whole on line one with time and ↗; step then model on a quiet line two, the model cut first  |
| State word            | All three seats                        | "Running · …" beside the dot              | Copy: the dot alone says it runs                                                                         |
| Follow-up row actions | Raycast accessories                    | Two text buttons beside the prompt        | Copy: icon buttons at the row's end, the title as name and tip; prompt keeps the width, two lines        |
| Changes figures       | GitHub's merge box                     | "0 into main", "811"                      | Copy: "1 revision into main", "Up to date with main", "2 files changed" only beside work to land         |
| Location              | Linear's property row                  | Two rows and a footer button              | Adapt: the folder row carries its copy and Open in editor; the machine under it; no footer               |
| Header counts         | Astra, Opus                            | Mixed wording                             | Adapt: a count only where it counts live things; the number alone for Automations                        |
| Hover-only actions    | Opus                                   | —                                         | Skip: an icon that appears only on hover hides Run now from a first look; the icons stay drawn           |
| Urgency-sorted cards  | Opus, Flash ("attention queue")        | Cards that need you already lead          | Skip for now: the column already orders needs first and freezes the order while open                    |

Seat disagreement: Astra put the model on its own third line; Opus and Flash on the second line after the step. The
second line was kept: three lines per subagent pushes the other cards down at 320 px.

## 3. The column's width

The column may be as wide as half the window while the conversation keeps 400 px, never under 240
(`ContextColumnBounds` in `packages/web-plugin/src/context-column.ts`). The column measures its stage and the window as
either changes, hands the handle that bound (keyboard and drag stop there), and carries the same bound in CSS, so a
width kept on a wider window is drawn clamped instead of squeezing the conversation. A device keeps what was dragged
(up to 2400 px); double-click and Home still reset it to 320.

## 4. What none of the references do that we need

1. A card is data any client draws (`ContextCard`): the new `when` on a fact and `beside` on an action are opt-in
   fields, and a client that ignores `beside` still draws the action in the footer.
2. A phone's one-line strip reads the same summaries: a bare count is named by its card ("Automations · 1").

## 5. Built

1. `feat(verification)`: `--storage key=value` on a scratch shot, to capture a device-kept width.
2. `feat(web)`: the column grows to half the window.
3. `fix(workspace)`: changed files counted from the fork point.
4. `feat(runtime-contracts)`: fact `when`, action `beside`.
5. `feat(web)`: one row rhythm, icon row actions, a fact's own actions on its row.
6. `feat(delegation)`: two-line Subagents rows.
7. `feat(workspace)`, `feat(host-open)`, `feat(triggers)`: the Changes, Where and Automations cards.

## 6. Visual council

One round, blind: before and after of the column at 360 and 560 px, cropped to the column, sides shuffled per pair.
No product reference captures were taken; the pairs are our before against our after, as the owner asked. The
round's checker counted the round (visual, three seats, three providers); its own median reads each answer's last
line, a blinded side, so the median of our side is taken by hand after unblinding.

| Seat                    | 360 before | 360 after | 560 before | 560 after |
| ----------------------- | ---------- | --------- | ---------- | --------- |
| Claude Opus 5.5         | 5          | 8         | 6          | 8         |
| GPT 6.3 Astra (medium)  | 5          | 8         | 6          | 8.5       |
| DeepSeek 4.1 Flash      | 6          | 8         | 5          | 8         |

Median of the after side: 8 at both widths; every seat would ship it. One Flash account sat: the second was not
reachable from this machine's CLI.

Findings kept as they are, with why:

1. Opus and Flash read the folder row's ↗ as not clearly "Open in editor": its name and tip say it, and the page has no
   editor glyph to reuse.
2. Opus and Astra missed a visible copy-path icon: it shows on hover and focus, and always on touch, as before.
3. Opus asked for the word "Running" back: all three round-1 seats said the dot says it; kept out.
4. Flash: header counts in three grammars ("2 running · 2 finished", "· 1"); Subagents counts two live states, so it
   keeps words.
5. All seats: two finished subagents are counted with no way to see them in the card: unchanged by this work.

## 7. Left apart

1. The thread header's change chip still reads "+0 −25" on a workspace whose base moved on: it reads `threads.changes`,
   not the seam fixed here.
2. A folded Changes card says "0 to land": a summary template has no test yet.
