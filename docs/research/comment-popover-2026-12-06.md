# The comment card on a message (r49, 2026-12-06)

Owner: the speech-bubble card on a message "feels weird": a two-line quote under a header rule, "No comments yet", a big
textarea "Comment · people only" and a greyed Comment button. Asked after Slack threads, Linear comments and Notion
comments: anchored, compact, a one-line quote, a field that grows, Enter sends, a clear empty state, who can see it said
once.

## Round 1 (neutral need, no notrecode screen)

Verbatim answers: [r49-seat-answers-2026-12-06.md](r49-seat-answers-2026-12-06.md#2-an-anchored-comment-card-on-a-chat-message).
All three seats (GPT 6.2 Sol, Claude Opus 5.5, DeepSeek 4.1 Flash) agreed on: the quote first and short, no title bar, a
one-line field that grows, the send arrow inside it, Enter sends and Shift+Enter breaks, one small line for who reads
comments, the empty card being the quote and the field. Flash alone kept a "No comments yet" line; Sol and Opus dropped it.

## References

| Product                         | Source                                                                                                                                       | What it does                                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Notion comment card             | [Notion help: comments](https://www.notion.com/help/comments-mentions-and-reminders) (`Page_comment.png`)                                    | Avatar, name, time, text; the reply field directly under it, one line, send arrow inside its end, no "Reply" button |
| Linear comment field and thread | [Linear docs: comments](https://linear.app/docs/comment-on-issues) (thread summary and thread menu images)                                   | "Leave a comment…" one line, arrow inside; rows of name + muted age; Resolve in the thread                          |
| Slack thread header             | [Slack help: threads](https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions) _(recall for the header's measures)_ | The parent message named once above the replies                                                                     |
| GitHub resolved conversation    | _(recall)_                                                                                                                                   | A resolved conversation folds to one line under the open ones, "Show resolved" opens it                             |

## Element → best → before → verdict

| Element             | Best                | notrecode before                               | After                                                                               |
| ------------------- | ------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| Quote               | Slack header        | two lines under a ruled header                 | one line, 12 px, 2 px bar, ellipsis; no rule under it when the card is empty        |
| Empty state         | Notion              | "No comments yet" body                         | the field's "Add a comment…" is the empty state                                     |
| Field               | Linear              | 56 px textarea, resize handle, button below    | one line that grows to six (`field-sizing: content`, rows from the draft's lines)   |
| Send                | Linear, Notion      | greyed "Comment" button under the field        | 30 px arrow inside the field's end, filled once there is text; Enter sends          |
| Who sees it         | Opus, Sol, Flash    | in the placeholder ("· people only")           | once, under the field: "Only people see comments, not the agent"                    |
| Placement           | Slack, Linear menus | right-aligned to the trigger, over the sidebar | start-aligned with the trigger, over the message it is about; 360 px, 8 px radius   |
| Focus               | Linear, Notion      | always the field                               | the field when empty; the dialog when a discussion is there (no ring while reading) |
| Replies             | Linear              | 12 px indent                                   | 1 px rail                                                                           |
| Resolved discussion | GitHub              | full height, same ink                          | one line (who resolved, its first words, Reopen), dimmed; a press opens it          |
| Phone               | Figma, Notion       | sheet, 13 px                                   | the same sheet at 14 px, safe-area bottom padding, 44 px targets                    |

Skipped: avatars (notrecode has no shared avatar part yet; one home per fact), emoji reactions, the overflow menu for
Resolve (a hidden action for the one thing people do here), a grab handle (the sheet is not draggable).

## Visual council

Sol and Opus scored blind pairs (sides shuffled each round; ours named below), DeepSeek Flash cannot read images. Our
side, desktop / phone:

| Round | Sol       | Opus      | Fixed after the round                                                |
| ----- | --------- | --------- | -------------------------------------------------------------------- |
| 1     | 8.8 / 8.6 | 7.0 / 7.5 | focus ring on an unread card, resolved not dimmed, phone text 13 px  |
| 2     | 8.4 / 8.2 | 7.5 / 7.5 | author weight 500, reply rail, quieter field border, phone safe area |
| 3     | 8.8 / 8.4 | 7.4 / 7.4 | resolved discussions fold to one line                                |
| 4     | 8.2 / 8.0 | 7.5 / 7.0 | reply rail 1 px so the quote bar stays the only bar                  |

Every seat shipped ours over the references in every round. Median of the two image seats: 7.85 desktop, 7.5 phone. What
Opus still asks for: avatars and hover-only icon actions (left out above), and a backdrop or grab handle on the phone
sheet (the page's other sheets have neither; a change for all of them, not this one).

Captures: [popover-sheet-1280.png](../../apps/web/artifacts/r49-comments/popover-sheet-1280.png),
[popover-sheet-390.png](../../apps/web/artifacts/r49-comments/popover-sheet-390.png) (main | after: empty, typing,
discussed | reference). The "after" phone cells also carry the chat typography change landed beside it
([chat-typography-2026-12-06.md](chat-typography-2026-12-06.md)).
