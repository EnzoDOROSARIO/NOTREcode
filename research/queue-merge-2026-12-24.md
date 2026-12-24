# Should queued messages be merged into one, or sent several at once? (2026-12-24)

**Answer: never merge the texts. Send all now hands the whole queue to the running turn, each message whole and in order
(built). Next: "Send all next" makes the waiting messages one task that starts when the running turn ends, each still a
message of its own. Grouping only a part of the queue waits until somebody asks for it.** The owner can veto each part.

Owner, 2026-12-23: "im wondering if we should be able to merge some queued items or send batches of them.."

## What others do

| Product                     | What it does                                                                                                                                            | Checked                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Claude Code                 | Queued messages go out in the order typed, after the running tool calls. Ctrl+Enter sends them all now, with the draft behind them. Up takes them back. | Read: code.claude.com/docs/en/interactive-mode |
| Cursor                      | Queued messages run one after the other and drag to reorder; Cmd/Ctrl+Enter sends now, read at the next tool call. No merging described.                | Read: its agent overview page                  |
| GitHub pull request reviews | Comments keep their place and go out together as one review.                                                                                            | From a council seat's memory                   |

Neither harness documents merging two queued messages into one.

## The council

Two seats, GPT Astra and Claude Opus, three rounds. A third (DeepSeek Flash) had no quota, so two providers voted.

| Round | Question                                      | Result                                                     |
| ----- | --------------------------------------------- | ---------------------------------------------------------- |
| 1     | Merge, group or neither                       | Both: group, each message kept separate                    |
| 2     | A link on each row, "send with the one above" | 8 and 6: too much work on a phone                          |
| 3     | "Send all next" first, rows second            | 8 and 7: both say build the first and wait with the second |

A score says how much of the seats' own advice was taken, not how good the idea is.

## What "Send all next" has to do

1. It is offered next to Send all, and in its place on a turn that reads nothing until it ends (Codex).
2. The group reads "3 messages, 1 task". Ungroup brings back what was there before.
3. Messages typed later are not in it; pressing again adds them.
4. Deleting or editing one keeps the others together. A pause keeps the group and starts nothing.
5. One queued message per turn stays the default (owner, 2026-12-12).

It needs one turn to read several posted messages, which the change that lets waiting mails share a turn brings to
`plugins/agent-loop/src/queue.ts`. That change had not landed when this was written.
