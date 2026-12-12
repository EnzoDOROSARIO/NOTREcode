# Chat and messaging UX patterns (2026-12-05)

What messaging software does well, and what of it translates to NOTREcode threads, where the other side of most
conversations is an agent. Written for owner round 20, item 3. The reusable rules live in the
[`chat-ux` skill](../../.agents/skills/chat-ux/SKILL.md); this file keeps the evidence and the translations.

## Method and sources

Sources fetched on 2026-12-05 (pages are data, quoted only as facts about the product):

1. Zulip help center: [Introduction to topics](https://zulip.com/help/introduction-to-topics) and
   [Resolve a topic](https://zulip.com/help/resolve-a-topic). The help center index on both pages also lists the
   features cited below (drafts, scheduled messages, reminders, edit history, read receipts, collapse a message,
   scroll to date, view as Markdown, follow/mute a topic, saved snippets).
2. Slack: [Send and read messages](https://slack.com/help/articles/201457107-Send-and-read-messages) (drafts autosave,
   "Drafts & sent" with Drafts / Scheduled / Sent tabs, Unreads view, mobile Catch Up with swipe to mark read or
   unread) and [Later is now To-dos](https://slack.com/help/articles/55757634348435-Later-is-now-To-dos) (saved items
   with a reminder became to-dos).
3. Telegram: [Replies 2.0](https://telegram.org/blog/reply-revolution) (quote a selected part of a message, tapping the
   quote jumps to the exact spot, reply in another chat), and its 2026 blog index (guest AI bots, bot-to-bot chats,
   ephemeral messages, buttons in messages). Silent and scheduled send: long-press the send arrow
   ([third-party guide](https://puc-telegram.com/blogs/1203/)).
4. Linear: [Inbox](https://linear.app/docs/inbox) (Priority tab separating notifications that need you, J/K through
   notifications, `G I` from anywhere) and [Comments and reactions](https://linear.app/docs/comment-on-issues)
   (threaded comments that can be marked resolved from the root).
5. Campfire (37signals ONCE): [product page](https://once.com/campfire) (rooms with unreads highlighted, saved searches
   in the sidebar, bots over a simple HTTP API, PWA with badges and push).
6. OpenAI [ChatGPT Business release notes](https://help.openai.com/en/articles/11391654-chatgpt-business-release-notes)
   (2026: an "Unread chats" section in the Codex command menu, answering Codex's questions inline while it keeps working,
   agents in Slack that answer follow-ups in a thread or only when mentioned, locked chats, pinned chats, group chats
   retired).
7. Beeper: [beeper.com](https://www.beeper.com/) (one inbox over many networks).
8. Superhuman: [Split Inbox](https://blog.superhuman.com/how-to-split-your-inbox-in-superhuman/) (inbox split by rule
   into tabs; snippets).
9. Signal: [Edit Message](https://support.signal.org/hc/en-us/articles/6255134251546-Edit-Message) (search snippet: edit
   up to 10 times within 24 hours; the page itself returned a bot wall).

Claims marked _(recall)_ come from product knowledge and were not re-fetched this session (web search failed after the
first batch: its API key did not resolve).

## Patterns

Each pattern: who does it, the mechanism, why it works.

### 1. Conversation unit: channels, threads, topics

1. **Slack threads** branch a reply off one message; "Also send to #channel" lifts an important reply back into the
   main flow _(recall; also in search results)_.
2. **Zulip topics** make every message carry a short subject inside a channel, so many conversations share a channel
   without interrupting each other, and readers catch up topic by topic. Topics are renamed, moved and **resolved**
   (a ✔ prefix, a bot notice, and `is:resolved` / `-is:resolved` filters).
3. **Discord forum channels** turn a channel into a list of posts with tags and guidelines _(recall)_.
4. **ChatGPT / Claude** treat each chat as one conversation; editing an earlier prompt creates a branch with `< 2/3 >`
   navigation _(recall)_.

Why it works: the unit you read is the unit you finish. Zulip's resolve gives each unit a done state.

### 2. Reply and quote

1. **Telegram** quotes a selected fragment, not the whole message; tapping it scrolls to the exact spot. A reply can go
   to another chat and still link back.
2. **iMessage / WhatsApp / Signal** swipe a bubble to reply _(recall)_.
3. **Slack** "Share message" embeds a message elsewhere with a link back _(recall)_.

### 3. Reactions as lightweight state

Slack teams use emoji as a status protocol (👀 looking, ✅ done) _(recall)_; Linear and Zulip have reactions; Zulip
lets you see who reacted. Reactions acknowledge without adding a message.

### 4. Drafts, scheduled send, silent send

1. **Slack** autosaves an unsent message as a draft and lists Drafts, Scheduled and Sent in one place; scheduled
   messages can be edited, rescheduled, sent now or cancelled.
2. **Zulip** has a drafts list, scheduled messages and reminders on a message.
3. **Telegram** long-press on send: schedule, or send without sound.

### 5. Unread triage

1. **Slack** Unreads view and mobile **Catch Up** (swipe right read, left keep unread); mark unread to come back.
2. **Linear Inbox** separates a **Priority** tab (needs you) from the rest; J/K through it; one shortcut from anywhere.
3. **Superhuman split inbox**: rules route mail into tabs so triage is one tab at a time.
4. **Zulip Inbox** groups unread by channel and topic; "configure where you land" decides whether opening a topic
   jumps to the first unread or the newest.
5. **Discord** draws a "new" divider at the first unread line and a "jump to present" bar _(recall)_.
6. **Codex (2026)** added an "Unread chats" section to its command menu.

Why it works: attention is the scarce resource; the app sorts by what needs you, then lets the keyboard clear it.

### 6. Mentions and audience

Slack `@here` / `@channel` / user groups, Zulip "view your mentions", Linear auto-subscribing whoever is mentioned.
Slack agents (per the OpenAI notes) can be set to answer only when mentioned or to follow a thread. The mention picks
the audience and the notification.

### 7. Presence and typing

Slack/Zulip status and availability, typing indicators everywhere, Zulip and WhatsApp read receipts. For people it
answers "is anyone there"; it is noise when it never changes.

### 8. Edit and delete with history

Signal allows ten edits within 24 hours and marks "edited"; iMessage edits and unsends inside a short window _(recall)_;
Zulip keeps a viewable edit history and can restrict it. The rule: editing is allowed, silently rewriting is not.

### 9. Search

Zulip has typed filters (`is:resolved`, `sender:`, channel, topic); Campfire saves previous searches in the sidebar;
Zulip "scroll to date". Search is a view with filters, not a box.

### 10. Pinned and saved

Slack saved items (with a reminder, they become to-dos), Zulip starred messages, Slack/Discord pins, ChatGPT pinned
chats. Saving is a bookmark; a reminder turns it into a task.

### 11. Attachments and voice

Slack audio/video clips, WhatsApp/Telegram voice notes with transcripts _(recall)_, Telegram adjustable link previews
(size, above/below, which link). Media carries context text cannot.

### 12. Notification control

Zulip follow/mute per topic and user, Do Not Disturb, per-channel levels; Telegram silent send (the sender lowers the
volume); Linear Priority filter. Control lives at the unit (topic/thread), not only globally.

### 13. Multi-device continuity

Drafts sync across devices (Slack); Codex Remote and ChatGPT mobile continue a desktop task, answer questions and
approve actions from the phone (OpenAI notes). Beeper merges networks into one inbox. The conversation follows the
person, not the device.

### 14. Long messages

Zulip "collapse a message" and "view as Markdown"; Slack truncates long posts with "Show more" _(recall)_; ChatGPT
"Intelligent UI" starts the answer while still thinking, then adds detail (OpenAI notes).

### 15. Bots

Campfire bots over a small HTTP API; Telegram buttons in messages, bot-to-bot chats and guest AI bots; Slack slash
commands and Block Kit buttons _(recall)_. The best bot messages carry their actions as buttons in the message.

## Translations for NOTREcode threads

What exists today (checked in this checkout): threads with fork, tree and full-text search (`plugins/threads`), Steer
while a turn runs, unread badges from the inbox (`plugins/inbox`, with snooze), presence (`plugins/presence`), side chat
(`plugins/side-chat`), annotations that quote a passage into the next message (`plugins/annotations`), shared CRDT drafts
(`plugins/drafts`, off by default), prompt snippets (`plugins/prompt-stash`), turn-end notices to the creating thread
(`plugins/thread-notify`), notification routing (`plugins/notification-routing`), timestamps.

Value and cost: H/M/L. Cost assumes the existing seams (operations, inbox, slots).

| #   | What                                         | Seen in                                                                                 | Translation for NOTREcode                                                                                                                                                                                   | Value | Cost |
| --- | -------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---- |
| 1   | Resolve a conversation unit                  | Zulip resolve topic, Linear resolved comment threads                                    | `threads.resolve` / `unresolve`: ✔ in the list, `is:resolved` filter in search and the sidebar URL state, a quiet notice row; auto-archive prefers resolved threads. Distinct from archive (done ≠ hidden). | H     | L    |
| 2   | Priority triage of what needs you            | Linear Inbox Priority tab, Superhuman split inbox, Slack Catch Up, Codex "Unread chats" | An inbox view split into **Needs you** (approvals, questions, failed runs) and **Updates** (turn ended, notices), J/K + one key per action (open, done, snooze, mark unread), `G I` from anywhere.          | H     | M    |
| 3   | First-unread divider and land-on-unread      | Discord new-messages line, Zulip "where you land"                                       | Opening a thread scrolls to the first message after your last read seq with a "New" divider and a "Jump to latest" bar; read position per participant from the inbox.                                       | H     | L    |
| 4   | Quote a fragment, jump back to it            | Telegram Replies 2.0                                                                    | Extend annotations: the quote keeps `{ messageId, range }`; clicking it in the transcript scrolls and flashes the source. "Reply in another thread" = quote into a new or side thread with a back link.     | M     | L    |
| 5   | Schedule / send later / send when idle       | Slack scheduled, Zulip scheduled + reminders, Telegram                                  | Send menu on the composer: **Send when the current turn ends** (queue, not steer), **Send at…**, **Remind me**. Scheduled rows in a Drafts & Scheduled list; editable, cancellable. Uses `triggers`.        | H     | M    |
| 6   | Drafts survive and are listed                | Slack Drafts & sent                                                                     | Per-thread composer draft stored server-side (not URL), synced across devices; a "Drafts" list in the palette. Reuse `plugins/drafts` storage when on, local fallback when off.                             | M     | M    |
| 7   | Edit with visible history                    | Signal, Zulip edit history                                                              | Editing a sent prompt = fork at that seq (already `threads.fork`) shown in place as `< 1/2 >` branch arrows, the ChatGPT model, over the existing tree; nothing rewritten silently.                         | H     | M    |
| 8   | Reactions as status protocol                 | Slack 👀/✅, Linear reactions                                                           | Reactions on agent messages that mean something: 👍/👎 feed `self-improve` friction, 📌 pins, ✅ on a plan step marks it done. Typed set, not free emoji.                                                   | M     | L    |
| 9   | Pinned / saved with reminder                 | Slack saved → to-dos, Zulip star, ChatGPT pinned chats                                  | Pin a message (decision, final answer, command) to the thread header's "Pinned" strip; save across threads with an optional reminder that becomes an inbox row.                                             | M     | L    |
| 10  | Mentions pick audience                       | Slack, Zulip, Slack agents "only when mentioned"                                        | `@agent` in a multi-participant thread routes the turn to that agent; `@person` creates an inbox row; agent "follow thread vs only when mentioned" as a per-thread setting.                                 | H     | M    |
| 11  | Presence and typing that mean something      | Slack status, typing indicators, read receipts                                          | Agent "typing" = the live phase (thinking, running `pnpm test`, waiting on approval) in the composer area; "seen by" on a human question answered from presence. No dots that never change.                 | M     | L    |
| 12  | Long message collapse and outline            | Zulip collapse, Slack Show more                                                         | Collapse long answers and tool output to a summary line + "Show all"; a per-message outline for answers with headings; collapse state per panel.                                                            | M     | L    |
| 13  | Search with typed filters and saved searches | Zulip filters, Campfire saved searches                                                  | `threads.search` grows `author:`, `is:resolved`, `has:diff`, `project:`, `before:`; saved searches as sidebar entries via URL state.                                                                        | M     | M    |
| 14  | Notification level per unit                  | Zulip follow/mute topic, Telegram silent send, DND                                      | Per-thread Follow / Default / Mute feeding `notification-routing`; a sender-side "silent" flag for agent notices; DND schedule.                                                                             | M     | L    |
| 15  | Actions inside bot messages                  | Telegram buttons in messages, Slack Block Kit, Campfire bots                            | Approval, question and plan-review rows render their typed commands as buttons in the transcript (approve, deny, pick an option); same command answers from the inbox and the phone.                        | H     | M    |
| 16  | Continue on the phone                        | Codex Remote, ChatGPT mobile, Beeper one inbox                                          | A phone-first "Needs you" view over the paired server: answer questions, approve, steer; the draft and read position follow the person.                                                                     | H     | M    |
| 17  | Voice note with transcript                   | WhatsApp, Telegram, Slack clips                                                         | Hold-to-talk on the phone composer; the transcript is the prompt, the audio an attachment. Off by default (spends tokens or a local model).                                                                 | L     | M    |
| 18  | Catch-up digest                              | Slack AI recaps _(recall)_, Zulip digest emails                                         | "While you were away": per thread, the turns since your last read collapsed into one summary row with the outcome (done, blocked, needs you). Cheap version needs no model: status + last answer excerpt.   | H     | L    |

## Top 8 ideas

Ranked by value over cost for a person running many agent threads.

1. **Needs-you triage** (rows 2 + 15 + 16): Linear's Priority tab with Telegram-style buttons in the row, one view on
   desktop and phone. Every question or approval answerable without opening the thread.
2. **Land on first unread + catch-up row** (rows 3 + 18): open a thread at the "New" divider with a no-model digest of
   what happened since you last looked.
3. **Resolve a thread** (row 1): Zulip's ✔ as a done state separate from archive, filterable, preferred by auto-archive.
4. **Send when the turn ends / send later** (row 5): the composer's missing third verb between Send and Steer, plus
   scheduled messages and reminders.
5. **Edit a prompt as an inline branch** (row 7): `< 1/2 >` arrows over the existing fork tree; nothing silently
   rewritten.
6. **@mention routing in multi-agent threads** (row 10): `@agent` picks who answers; agents follow a thread or answer
   only when mentioned.
7. **Fragment quote with jump-back** (row 4): annotations that keep their anchor and scroll to it; reply into another
   thread with a back link.
8. **Live phase as "typing"** (row 11): replace generic activity dots with what the agent is doing now, and "seen by"
   on human questions.

## What did not survive

1. Free emoji reactions: noise without meaning to an agent; kept only a typed set (row 8).
2. Read receipts for agent messages: an agent always "reads"; kept only for human-to-human questions.
3. Stories, stickers, GIFs, name colors: no job in a work thread.
4. Ephemeral / locked chats: secrets already live as `secret:ALIAS`; revisit only if transcripts need a lock.
5. Channels as a separate layer above threads: projects and spaces already group threads; adding Discord-style
   channels would be a second grouping system (golden rule 15).
6. Unsend: agents may already have acted on a message; edit-as-branch (row 7) covers the need honestly.

## Turn rail scopes (2026-12-11)

| Element     | Reference                                                                                                                                                                                                                     | Previous rail                      | Decision                                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn scopes | [dshfiles chat's turn map](https://github.com/astahmer/dshfiles/blob/main/plugins/%40dshfiles/chat/docs/screenshots/turn-map.png): All, Questions, Errors, Edits with counts. `TurnNavigator` puts a radio menu by the marks. | One file-edit toggle.              | Adapt the scopes and the 32 px counted menu; make the main action a one-press User messages toggle, with a chevron for all scopes.                                   |
| Time        | [dshfiles compact message chrome](https://github.com/astahmer/dshfiles/blob/main/plugins/%40dshfiles/chat/src/native/chat/message-chrome.ts): local time, full date available.                                                | Optional timestamp slot on hover.  | Keep the preference-backed stamp in both hover card variants and expose the time when a mark is focused by a screen reader.                                          |
| Phone       | dshfiles uses a wide sheet for its turn list.                                                                                                                                                                                 | No rail controls in a narrow pane. | Adapt to a 44 px inline control row with scope selection and stepping, no overlapping mini-marks.                                                                    |
| Selection   | [Slack search modifiers](https://slack.com/help/articles/202528808-Search-in-Slack) constrain by author as a read lens, not as message mutation.                                                                              | Transcript has no author lens.     | Use the human-message lens on the transcript, keeping question, error and edit scopes as turn navigation. Persist the picked scope in the panel URL, not menu state. |

Default light theme, three scripted prompts, same scratch server: [desktop menu (1280×800)](../../apps/web/artifacts/turn-rail/desktop-scope-menu.png), [desktop timestamp](../../apps/web/artifacts/turn-rail/desktop-scope-timestamp.png), [phone menu (390×844)](../../apps/web/artifacts/turn-rail/phone-scope-menu.png). The browser check turns on User messages, reloads, waits for the prompt and timestamp, opens the menu, checks Escape and Back, then opens the desktop link in a fresh phone context.

Visual council (2026-12-11): Alex 8, Opus 8, validated median 8. Mathias voted 8 but his answer was below the council checker's minimum length. Opus asked for one phone chip: the follow-up joins a 44 px toggle segment to a segment that labels the current scope and opens the menu. The desktop rail keeps its compact controls.
