# How should a chat show the answers someone gave to several questions at once?

Copy opencode's record: one block, each question in a muted line, the answer in the normal text colour, a skipped one
still in its place. Take two things from GOV.UK's "check answers" page: the question rewritten as a short statement, and
question and answer side by side where there is room, stacked on a phone. (Since 2026-12-25 the answer stands under its
question at every width, see [below](#stacked-at-every-width-2026-12-25).) We depart from both in three points: a list
above five answers folds, a person's own words stand under the choice in quotes, and an answer that came late or was
applied without them says so in words.

Question behind it: nine answers sent in one form arrived as nine grey bubbles of raw text, each with an internal id
(asks `m8ernfv1`, `wgps49q2`). What does one record show before anyone opens it, at 1280 and at 390 px?

## References

| Reference                                                                                         | What it does                                                                                                                                                                                    | How we know                                                                                                               |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [opencode](https://github.com/anomalyco/opencode), web                                            | A "Questions" row with "5 answered", open once answered; items 12 px apart, question over answer 2 px apart, 13 px, question muted; "(no answer)" when skipped; the question is never shortened | read in source: `packages/session-ui/src/tools/tool-renderer.tsx:2935`, `components/message-part.css:1797` at `8fbc3def1` |
| opencode, terminal                                                                                | The same two lines per question, one empty line between questions                                                                                                                               | read in source: `packages/tui/src/routes/session/index.tsx:3814`                                                          |
| t3code                                                                                            | A timeline row "Answered questions" with a preview of the question; opened, each question over its indented answer, both in the same muted colour, 8 px apart                                   | read in source: t3code apps/web/src/session-logic.ts:562 and components/chat/TimelineWorkEntryRow.tsx:875 at `6c0626ae6`  |
| [Slack workflow form](https://slack.dev/workshop/automate-a-team-stand-up-with-workflow-builder/) | One message for the whole form: who sent it, then question in bold over answer in regular weight; no frame                                                                                      | seen in a screenshot (step 6 of the workshop)                                                                             |
| [GOV.UK summary list](https://design-system.service.gov.uk/components/summary-list/)              | Question 30 % wide beside the answer from tablet width, stacked below it; a quiet line between rows; the question is bold                                                                       | read in source: `summary-list/_index.scss`, v5.11.0                                                                       |
| [GOV.UK check answers](https://design-system.service.gov.uk/patterns/check-answers/)              | "rewrite long questions as shorter statements"; a skipped optional question shows "Not provided"                                                                                                | documented                                                                                                                |

Two models asked the need in neutral words (no picture, no name of ours) both proposed a muted question with a stronger
answer, one header with the count, notes in quotes cut to two lines, and folding from the fourth answer. The third seat
(Codex) and DeepSeek had no usage left.

## Findings

| Finding                    | Who                                                       | Why it works there                                                                                                            | NOTREcode before            | Verdict                                                                                                       |
| -------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| One message for one form   | all                                                       | the form was one act                                                                                                          | one bubble per answer       | copy                                                                                                          |
| Skipped stays in its place | opencode, GOV.UK                                          | the record is complete                                                                                                        | "skipped" inside raw text   | copy; the word is "Skipped", as on the form's button                                                          |
| Which of the two is strong | split: opencode the answer, Slack and GOV.UK the question | Slack and GOV.UK are read by someone who did not fill in the form; here the reader wrote the answers and looks for the choice | neither                     | take opencode's side                                                                                          |
| Side by side when wide     | GOV.UK                                                    | short questions and short answers                                                                                             | none                        | adapt: equal columns, our questions are longer than its keys                                                  |
| Short question             | GOV.UK                                                    | the form's author rewrites it                                                                                                 | full text, often four lines | adapt: whole up to 90 characters, else the asking sentence or the agent's header; a press opens the full text |
| Line between rows          | GOV.UK                                                    | ties each row to its "Change" link                                                                                            | none                        | copy, quietly: without it a quote ran into the next question (both council seats)                             |
| Fold a long record         | the two models                                            | nine rows push the reply off a phone                                                                                          | none                        | adapt: the first five in order; the heading counts late and skipped ones                                      |

## What none of them do

1. An answer with the person's own words beside the choice: a quoted line under it, three lines, the rest on press.
2. An answer that came after the question expired, or that the agent applied because nobody answered: said in words.
3. Old messages: the text sent before this change is read back into the same record, and shown as it is when it cannot
   be read.

## Visual council

References: Slack's posted form and GOV.UK's "check answers" page, 1280 and 390 px. Bar: median 8.

1. Round 1, 7.5 (Opus 5.5: 7, Astra: 8). Rows with a note or a late answer moved in front of the folded ones, so "Show 4
   more" hid answers that belong before the last one shown; rows ran together; a last sentence alone said "their row" with
   nothing before it; "Answered after it expired" read as if it did not count; two headings for one thing. All changed.
2. Round 2, 8 (Opus 5.5: 7, Astra: 9). Both would ship ours inside a chat, and both named one wrong word: "7 answered · 1
   late" counted the late answer as not answered. It now reads "8 answered (1 late) · 1 skipped"; no council saw that last
   wording. Not taken: a softer, indented note (round 1 asked for the opposite), and the chevron beside the question
   (one judge; every fold here keeps it at the row's end).

## Stacked at every width (2026-12-25)

The owner, on the record of several answers (ask `z4jzr6by`): "should we vertical too like Q above and A below (like when
single)?" Yes. The answer now stands under its question for one answer and for many, on a desktop and on a phone, as in
opencode and Slack; the side by side taken from GOV.UK is gone. Its keys are two or three words, our questions are whole
sentences, so half the width broke both over several lines.
Visual council, same references: 8 (Opus 5.5: 7, Astra: 9). Taken from it: only a row that opens keeps room for the
chevron, so the others use the whole line on a phone; no council saw that last step. Not taken: other words for "late", and
no fill behind an opened row (it is the row under the pointer).

## Not checked

1. Claude Code's own terminal record ("User answered Claude's questions:"): only seen described in third-party issues.
2. Slack's phone layout.
3. Ideas kept for later, not built: the agent writes each choice as a full sentence, and a filter that lists only
   decisions.
