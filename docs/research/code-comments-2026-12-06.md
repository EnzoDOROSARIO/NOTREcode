# Comments on code lines, sent as one message (r49, 2026-12-06)

Owner: in the Files panel, plain file and diff alike, a person selects a line or a range and adds a comment; comments
collect as a draft list ("3 comments") and go together to an existing thread (picker) or a new one, as one message
carrying `file:line` references and the quoted code, so the agent can act on each. Reuse the annotations and comments
plugins rather than a third system.

## Round 1 (neutral need)

Verbatim answers: [r49-seat-answers-2026-12-06.md](r49-seat-answers-2026-12-06.md#1-comments-on-code-lines-sent-as-one-message).
All seats named GitHub's pull request review first (gutter `+`, shift-click range, inline box, pending comments with a
count, one Submit), then Cursor's Add to chat (the code travels as `path:line` + the quote) and Gerrit/GitHub mobile for
the batch list and touch. Shared advice: one action sends, nothing sends by itself, drafts survive a reload, numbered
remarks with fenced code so the agent can answer "1 done, 2 question". Opus and Sol's extra idea: re-anchor a comment
when the agent moved the code before Send (left for later, below).

## References

| Product                      | Source                                                                                                                                                                                               | Taken                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| GitHub pull request review   | [Commenting on a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/commenting-on-a-pull-request) (`hover-comment-icon.png`) | line-number press, Shift-click range, the box under the last line     |
| GitHub "Finish your review"  | [Reviewing proposed changes](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request)              | pending comments kept as cards under their lines, a count, one Send   |
| Cursor / VS Code Add to chat | _(recall)_                                                                                                                                                                                           | the agent reads `path:start-end` and the code fenced, then the remark |
| Graphite submit bar          | _(recall)_                                                                                                                                                                                           | a foot bar with the count and the destination                         |

## Which system

One system (golden rule 15, lead's decision, [plans/09-decisions.md](../../plans/09-decisions.md)): **annotations**. It
already kept one person's draft quotes per thread in SQLite and sent them with the next message as quote parts the model
reads; a code comment is the same draft with a `path` and lines. The **comments** plugin is people-only discussion that
never reaches the agent, so it is the wrong home. `reviews.threadComment` did the same job for diff lines only, with its
own table and part kind: it is migrated onto annotations in the following revision.

## Built

| Element       | Best             | maocode                                                                                                             |
| ------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| Select        | GitHub           | line number press; Shift-press extends to a range (`aria-pressed` on every selected line)                           |
| Start         | GitHub           | "Comment on lines 4–5" under the selection, always visible (a phone has no hover), 44 px on touch                   |
| Box           | GitHub           | under the last line, ⌘Enter / Ctrl+Enter adds, Esc leaves; Cancel and Add comment                                   |
| Pending       | GitHub           | a card under its last line: "Lines 4–5", the words, ×                                                               |
| Batch         | GitHub, Graphite | foot bar: "2 comments · 2 files", destination picker (This thread, New thread, recent threads by name), Send        |
| After Send    | —                | "Comments sent to Upload fixes" in the bar; the agent's turn starts there                                           |
| Message       | Cursor           | quote parts with `path`, `startLine`, `endLine`; the model reads `Annotation 1 on src/upload.ts:4-5:` + fenced code |
| Every channel | —                | `annotations.send` (agent tool, MCP, `mao annotations send <thread> --to <id                                        | new>`), `page.annotations.send` |

Proof: `plugins/annotations/test/annotations.test.ts` (send to another thread and to a new one, model prompt holds
`src/upload.ts:4-5` and the code; red before), `plugins/tools-core/test/files-panel.effect.test.ts` (range, box, draft,
picker, Send), and the scratch run behind the sheets: the target thread's transcript reads
`[quote src/upload.ts:4-5: Read the retry count from settings instead of 3.] [quote src/upload.ts:8: …]` followed by the
agent's reply.

Captures: [code-comments-sheet-1280.png](../../apps/web/artifacts/r49-comments/code-comments-sheet-1280.png),
[code-comments-sheet-390.png](../../apps/web/artifacts/r49-comments/code-comments-sheet-390.png) (main | after | GitHub).

## Visual council

Sol and Opus scored blind pairs (ours against the GitHub captures, sides swapped per pair); DeepSeek Flash reads no
images. Our side, desktop / phone:

| Round | Sol       | Opus      | Fixed after the round                                                                   |
| ----- | --------- | --------- | --------------------------------------------------------------------------------------- |
| 1     | 5.6 / 8.6 | 3 / 8     | void: the desktop crop fell outside the capture (black); re-cropped                     |
| 2     | 8.6 / 8.2 | 7.5 / 7.0 | the count on Send (`Send 2`), Discard (GitHub's Discard review), no hover band in shots |
| 3     | 8.6 / 8.2 | 7.5 / 7.0 | "to" before the picker on desktop (both seats: the picker must read as a destination)   |

Both seats shipped ours over the GitHub collage on both widths every valid round. Median of the two: 8.05 desktop, 7.6
phone. What Opus still asks for, left with the reason: editing a draft in place (× and re-add today; `annotations.update`
exists, the card has no edit yet), a collapsible "Pending comments" list (the cards sit under their lines, one home), a
bottom-sheet box on a phone (the box is inline like GitHub mobile's), and long lines clipped on a phone (the Files
panel's own horizontal scroll, unchanged here).

## Left out, with the reason

1. Re-anchoring a draft when the file changed before Send (Opus, Sol): the quote travels with the comment, so the agent
   still sees what was meant; a stale mark needs the file's revision on the draft.
2. Old-side lines of a deletion in the inline diff: the removed rows draw without a line button today, so they cannot be
   selected; the change set's comments come with the `reviews.threadComment` migration.
3. Keyboard range select: the line buttons are tab stops; whether Shift+Enter on a line button extends the range (the browser's synthetic click carrying Shift) is ⚠ unverified, and j/k moves are not wired.
