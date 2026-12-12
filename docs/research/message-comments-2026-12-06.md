# Comments on a message (multiplayer M7, 2026-12-06)

The need: people sharing a thread talk about one message (a plan step, an answer) without steering the agent, and a
person they name hears about it. Built as `plugins/comments`; the plan is
[plans/work/multiplayer.md](../../plans/work/multiplayer.md) §8.4 and §9 M7.

## References

Details marked _(recall)_ were not re-checked in the product for this note.

| Product                                                                                                                                     | Where the comment lives                                | Entry                                                                   | Thread shape                                                   | Resolve                                                                                  | Mentions                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Linear ([comments](https://linear.app/docs/comment-on-issues), [notifications](https://linear.app/docs/notifications))                      | Under the issue, and on a selection of its description | Comment box at the foot; a quote of the selected text on top _(recall)_ | One level of replies under each comment                        | Resolve a thread; it collapses to one line with who resolved _(recall)_                  | `@name` → the person's inbox, grouped per issue |
| GitHub review comments _(recall)_                                                                                                           | On a diff line                                         | `+` on the line opens an inline thread                                  | One conversation per line, replies flat                        | "Resolve conversation" folds it, "Unresolve" reopens; resolved ones sort after open ones | `@user` → notification                          |
| Figma ([observation and comments](https://help.figma.com/hc/en-us/articles/360040322673-Follow-along-with-observation-mode)) _(recall)_     | Pinned on the canvas                                   | A pin; clicking it opens a popover                                      | The popover: first comment, replies, a reply field at its foot | A check mark in the popover's corner                                                     | `@name` → notification and email                |
| Liveblocks ([comments](https://liveblocks.io/blog/new-react-components-for-adding-realtime-presence-and-contextual-commenting-to-your-app)) | Anchored to anything                                   | A composer in a popover or inline                                       | Threads with replies                                           | Resolved flag per thread                                                                 | Inbox grouped per thread                        |

## Element by element

| Element                               | Best at it                                         | notrecode before                                      | Verdict                                                                                             |
| ------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Anchor                                | GitHub (the line), Linear (the selection)          | annotations quote a passage for the agent only        | Adapt: the message, with its words kept as an excerpt (D12); tool calls and diff lines later (M13)  |
| Entry beside the content              | GitHub's `+` on hover                              | the message's Copy and time (`timeline.message.meta`) | Copy: Comment beside Copy, hover on desktop, always on a phone                                      |
| Count without hover                   | Linear's reply count, GitHub's conversation marker | none                                                  | Copy: the open-discussion count keeps the row's actions visible (`data-meta-pinned`)                |
| Popover with reply field at the foot  | Figma                                              | the annotations popover (DSH)                         | Copy: excerpt on top (GitHub's quoted line), discussions, one field at the foot; a sheet on a phone |
| One level of replies                  | Linear                                             | —                                                     | Copy: a reply to a reply joins the first comment                                                    |
| Resolve / Reopen, resolved after open | GitHub                                             | —                                                     | Copy; nothing is deleted (golden rule 17)                                                           |
| Mention → inbox                       | Linear, Liveblocks                                 | message mentions → `mentioned` rows                   | Reuse: the same resolver and row kind                                                               |
| Who may comment                       | Google Docs / Notion "commenter"                   | `comment` right with no operation                     | Build: members guard `comments.add`/`resolve` with `comment`                                        |

## Not copied

1. Figma's canvas pins and Linear's text-selection anchors: v1 anchors whole messages (council, D12).
2. Email for unread comments (Liveblocks, Figma): the inbox's own channels deliver.
3. Editing and deleting a comment: left out of v1; nothing is deleted anyway.
