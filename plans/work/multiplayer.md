> Status (2026-12-05): **Proposed**, for the lead to validate with the maocode lead. Decisions marked `OPEN` in §6.

# Multiplayer UX: presence, follow, comments, roles, conflicts (plan, 2026-12-05)

Owner round 21 item 6: "Multiplayer UI/UX: research the best non-harness apps (Figma, Linear, Notion, Google Docs,
Slack huddles, Tuple…), then the watchtower list; write a plan; validate with the maocode lead." The transport, identity
and permission layers already exist ([plans/04](../04-federation-multiplayer.md)); this plan is about what people see
and do when several humans and agents share a thread.

## 1. What maocode has (2026-12-05, main@origin)

| Piece                     | What it does                                                                                                                                              | Where                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Presence leases           | `presence.watch/list/leave/changed`; humans, devices, peers, agents and active runs; header chip "3 watching" with initials; leaves on tab hide             | [plugins/presence](../../plugins/presence/README.md)             |
| Shared drafts + carets    | Yjs drafts, `drafts.cursor` ephemeral carets; the thread composer binds to a shared draft once a second person is present; named carets drawn over the field | [plugins/drafts](../../plugins/drafts/README.md), `apps/web/src/web/views/shared-composer.ts` |
| Roles and grants          | members roles owner/admin/member/viewer; per-thread rights `read`/`queue`/`steer`/`approve`/`manage`; fails closed                                         | [plugins/members](../../plugins/members/README.md)               |
| Invites and guests        | `invites.create` viewer/member, single-use or link, guest ceiling, revoke                                                                                 | [plans/04-federation-multiplayer.md](../04-federation-multiplayer.md)                             |
| Share links               | read-only public page with passphrase                                                                                                                     | `plugins/share-links`                                            |
| Team feed and comments    | roster, feed of teammates' threads, comments                                                                                                              | [plans/04-federation-multiplayer.md](../04-federation-multiplayer.md)                                   |
| Annotations               | select a passage, comment; carried to the agent with the next message                                                                                     | [plugins/annotations](../../plugins/annotations/README.md)       |
| Federation                | did:key peers, shared threads/agents across installations; presence and drafts do not cross installations                                                 | [plans/04](../04-federation-multiplayer.md)                      |

Missing for a person: where others are (only a count and initials), following someone, commenting for people (not the
agent) on a message or tool call, a commenter role, attribution on races (two approvals, two steers), presenting.

## 2. How the best non-harness apps do it

| App                  | Presence                                                                                        | Cursors / selection                                                    | Follow                                                                                                            | Comments                                                                                       | Permissions                                                      | Conflicts                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Figma                | Avatar stack in the toolbar, colour per person                                                  | Named cursors on canvas; cursor chat (`/`) as an ephemeral bubble        | Click an avatar → observation mode (your viewport tracks theirs, any input of yours stops it); **Spotlight** asks everyone to follow you | Pinned to canvas coordinates, threaded, resolve, mentions                                      | owner / editor / viewer (viewers comment)                         | Server-authoritative per document; last-writer-wins **per property**; fractional indexing for order; a client's unacknowledged edits win over incoming echoes |
| Linear               | Avatars on the issue being viewed                                                               | Live carets in issue descriptions only                                   | —                                                                                                                 | Threaded comments with reactions; resolve; mentions go to the inbox                            | workspace roles, private teams, guests                            | Sync engine, LWW per field; CRDT only for description text; field changes listed in the activity log with author                           |
| Notion               | Avatars faded unless the person is looking now; the avatar moves to the block they are in      | Block-level carets                                                     | Click avatar → jump to where they are                                                                             | On a block or a text selection; discussions; resolve; page "updates"                           | Full access / can edit / **can comment** / can view, inherited per page | Block-level merge; page history with restore                                                                                    |
| Google Docs          | Avatars top right; anonymous animals for link viewers                                            | Coloured carets with name flag                                         | Click avatar → jump to their caret                                                                                | Comments on a selection; `+mention` assigns an action item; **Suggesting** mode = proposed edits to accept/reject | viewer / **commenter** / editor                                  | Operational transformation; version history with named versions                                                                            |
| Zed / VS Code Live Share | Collaborators in the title bar / participant list                                           | Per-person carets and selections; per-user undo (Zed)                   | Click avatar or "follow next collaborator" shortcut; Live Share **Focus** asks all to follow                      | —                                                                                              | shared terminals/servers read-only by default (Live Share)        | CRDT buffers (Zed)                                                                                                                       |
| Tuple                | Who is in the pair call                                                                          | Both cursors live, both can drive by default                           | Implicit: you see their screen                                                                                    | Draw on the shared screen                                                                      | Remote control can be switched off                               | One machine owns state; control is shared, not merged                                                                                      |
| Slack huddles        | Avatars of who is in the huddle on the channel                                                  | Draw / cursors on a shared screen                                      | Implicit via screen share                                                                                         | Huddle thread keeps links and notes, saved to the channel                                      | channel membership                                               | —                                                                                                                                         |
| Liveblocks apps      | `useOthers` / avatar stack per room                                                              | `<Cursors>` component; selection presence                              | "Follow user" is a common recipe on presence data                                                                 | Threads anchored to anything, resolve, mentions; **inbox grouped per thread**; email for unread via webhooks | per room: write / read / presence-only                            | LiveObject/LiveList storage (LWW-style) or Yjs                                                                                           |

Sources: [Figma multiplayer engineering](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/),
[Figma spotlight / observation](https://help.figma.com/hc/en-us/articles/360040322673-Follow-along-with-observation-mode),
[Figma cursor chat](https://help.figma.com/hc/en-us/articles/4403130802199-Use-cursor-chat-in-Figma-Design),
[Linear sync engine notes](https://www.fujimon.com/blog/linear-sync-engine),
[Linear comments](https://linear.app/docs/comment-on-issues), [Linear notifications](https://linear.app/docs/notifications),
[Notion collaboration (Notion VIP)](https://www.notion.vip/insights/collaborating-in-notion-comments-mentions-reminders),
[Google Docs version history](https://www.ziziastudio.com/blog/google-docs-version-history),
[Zed channels / follow](https://zed.dev/docs/collaboration/channels),
[VS Code Live Share follow/focus](https://learn.microsoft.com/en-us/visualstudio/liveshare/use/coedit-follow-focus-visual-studio-code),
[Tuple](https://tuple.app/l/pair-programming), [Slack huddles](https://slack.com/help/articles/4402059015315-Use-huddles-in-Slack),
[Liveblocks presence and comments](https://liveblocks.io/blog/new-react-components-for-adding-realtime-presence-and-contextual-commenting-to-your-app),
[Liveblocks comment notifications](https://liveblocks.io/docs/guides/how-to-send-email-notifications-of-unread-comments).

What they agree on:

1. **Presence answers "where", not only "who"**: the avatar sits where the person is (Notion block, Figma viewport,
   Docs caret) and fades when they are idle.
2. **Clicking a person follows them**, and any own input stops following (Figma, Zed, Live Share). The inverse,
   "everyone follow me", exists in every tool used for meetings (Spotlight, Focus).
3. **A commenter role exists everywhere** between viewer and editor.
4. **Comments are anchored, threaded, resolvable, and mentions land in one inbox** grouped per thread.
5. **Conflicts are mostly avoided by granularity**: LWW per field or property, CRDT only for long text, a single
   authority orders everything else. Nobody shows a merge dialog.

## 3. Watchtower list (plugins/watchtower sources)

From the curated `multiplayer-threads` and `agent-messaging` rows of
[catalog.ts](../../plugins/watchtower/src/catalog.ts) plus the local reference checkouts:

| Project           | Multiplayer today                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Happier           | Session sharing view/edit + public link. Roles spelled out per action: viewers inspect; editors enqueue, edit/reorder/discard pending messages, dispatch/steer/interrupt; owner-only provider cancel (`~/.references/happier/docs/pending-delivery.md`). Presence is ephemeral, not persisted (`docs/protocol.md`). |
| Multica           | Humans and agents on one board, roles, comments with mentions, inbox pings when an agent needs a call                                                                                             |
| Paperclip         | Several human users in a mixed human/agent org chart; task comments; an approval queue                                                                                                            |
| Cursor            | Shared background agents and team follow-ups                                                                                                                                                      |
| Conductor         | Cloud multiplayer (partial)                                                                                                                                                                       |
| Amp               | Team threads visible to the workspace (model taken in [plans/04-federation-multiplayer.md](../04-federation-multiplayer.md))                                                                                                              |
| OpenCode          | Read-only share links                                                                                                                                                                             |
| t3code            | Several devices of one account, no second person                                                                                                                                                  |
| dshfiles / DSH    | Multi-host, mentions; agent tree messaging                                                                                                                                                        |
| Claude Code, Codex, pi | Single user                                                                                                                                                                                   |

Nobody on the list has live "where is everyone" presence, follow mode, or people-to-people comments anchored on a tool
call or a diff line. Happier's per-action role table is the clearest permission model and maps directly onto maocode's
rights.

## 4. Principles for maocode

1. **Agents are participants in every multiplayer surface**: an agent run has an avatar, a "where" (the tool call or file
   it is on) and can be followed like a person.
2. **Follow and present are page state, not video**: golden rule 12 already makes the page state readable data, so
   following someone is subscribing to their published focus (thread, panel kind, anchor), never screen sharing.
3. **One authority per resource stays** ([plans/04](../04-federation-multiplayer.md) consistency table): the thread log,
   runs and approvals are ordered by the owner; only drafts and pages are CRDT. UI shows attribution instead of merges.
4. Everything is an operation and a plugin: presence focus, follow, comments and roles are operations with CLI, MCP and
   palette entries (golden rule 3); disabling any of them leaves single-player intact (golden rule 1).

## 5. Ranked slices

Value first, then cost. Each slice: operations, web/TUI parts, proof. Two-browser system tests run on cachyos.

| #   | Slice                                    | What                                                                                                                                                                                                                                                                                                                  | Touches                                                                                               | Proof                                                                                                                     | Cost |
| --- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---- |
| M1  | **Presence with "where"**                | `presence.watch` gains an optional `focus { panel, anchor }` (panel kind + message/tool-call id); the header avatar stack shows each person and agent run, faded when idle (Notion), with a tooltip "reading message 12" / "running `edit` on foo.ts"; thread list rows show live avatars. Focus is published only while the tab is visible. | `plugins/presence` contracts + store, header chip, thread-list rows, TUI header                       | unit: focus stored and folded; two-browser: B sees A's avatar move from panel to panel; agent row shows its tool          | S–M  |
| M2  | **Follow a person or an agent**          | Click an avatar (or palette "Follow …", `F` on a focused avatar) → your focused thread panel tracks their `focus`: opens the thread, scrolls to the anchor; any own scroll/key/click stops it with a toast "Stopped following Alice · Resume". Following an agent tracks its current tool call.                          | new page command `page.follow { participant }`, presence `changed` stream, thread panel scroll anchor | two-browser test: A follows B, B scrolls to message 40, A's panel shows 40; A presses a key → follow ends                  | M    |
| M3  | **Attributed races**                     | Approvals, steers and queued messages show who: "Approved by Alice · 2 s ago" replaces the approve button for everyone else (first decision wins, later ones get a typed `AlreadyDecided` with the winner); queue rows carry an author avatar; steer lines say "steered by Bob".                                        | runs approvals, queue component, thread timeline                                                       | unit: two concurrent `approve` → one wins, other `AlreadyDecided`; browser: B's button turns into the attribution          | S    |
| M4  | **People comments on anything**          | One `comments` plugin: thread of comments anchored to a message, a tool call, a diff hunk line or a page block; resolve/reopen; mentions → `plugins/inbox` grouped per thread (Liveblocks); a comment can be sent to the agent with one action (today's annotations become that action, see D4).                           | new plugin (or annotations grown), inbox, message/diff parts                                          | unit store + guards; two-browser: A comments on a tool call, B gets an inbox row, resolves it, A sees resolved             | M    |
| M5  | **Commenter role and a share sheet**     | Add a `comment` right between `read` and `queue`; invites and `threads.share` offer viewer / commenter / member / owner presets (Docs, Notion, Figma); the share sheet lists who has access with their live presence.                                                                                                     | `plugins/members` rights, `plugins/invites` presets, share sheet                                       | denial tests per op family; browser: a commenter sees the comment box but no composer                                    | M    |
| M6  | **Present (spotlight)**                  | "Present" makes your focus the default follow target for everyone in the thread: they get a banner "Alice is presenting · Follow / Ignore" (never forced, D7); Esc leaves.                                                                                                                                                | `page.present`, presence flag                                                                         | two-browser: B accepts, follows A across two threads                                                                    | S    |
| M7  | **Carets on every shared surface**       | Reuse `cursor-overlay.ts` on spaces pages and plan drafts; selection highlights in the person's colour; agent edits show an agent caret for a few seconds where the delta landed.                                                                                                                                       | spaces/drafts views                                                                                   | browser test on a spaces page with two editors and a server-side agent delta                                              | S    |
| M8  | **Activity line for thread settings**    | Changes to model, goal, budget, sharing and workspace on a thread appear in the timeline with their author (Linear activity log).                                                                                                                                                                                       | threads events, timeline part                                                                          | unit: change → event with participant                                                                                     | S    |
| M9  | **Federated presence and carets**        | Presence leases and draft cursors cross installations over federation for shared threads (invite-collab §8 q7).                                                                                                                                                                                                        | presence + drafts over the relay                                                                      | two installations system test                                                                                            | L    |
| M10 | **Voice / huddle**                       | Deferred: link out to an external call; no media stack in maocode.                                                                                                                                                                                                                                                       | —                                                                                                     | —                                                                                                                         | —    |

Order: M3 (cheap, fixes a real race), M1, M2, M5, M4, M6, M7, M8, then M9. M1–M3 can run in parallel (disjoint files).

## 6. Decisions (`DECIDED` 2026-12-05, maocode lead)

| #   | Question                                                   | Decision                                                                                                                                  | Status     |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| D1  | What presence publishes                                    | Where you are (thread, panel), only to people who can read that thread or panel; each person can hide it; never to share-link viewers.  | `DECIDED`  |
| D2  | Follow granularity                                         | Follow moves the focused thread, panel and scroll anchor; it never rearranges the follower's layout.                                      | `DECIDED`  |
| D3  | Following an agent run                                     | Yes, read-only: the same follow command as for a person.                                                                                  | `DECIDED`  |
| D4  | Comments and annotations                                   | One `comments` plugin with an audience (people, agent, both), the audience enforced server-side.                                         | `DECIDED`  |
| D5  | A comment right                                            | A `comment` right and a commenter role in members and invites.                                                                            | `DECIDED`  |
| D6  | Approval race                                              | First approval wins; the other approver sees "Already approved by Alice"; idempotent on the approval id.                                 | `DECIDED`  |
| D7  | Force-follow                                               | No: a presenter cannot force guests to follow.                                                                                            | `DECIDED`  |
| D8  | Shared composer                                            | Stays shared; each send shows its author.                                                                                                 | `DECIDED`  |
| D9  | Voice and huddles                                          | Deferred ([31-deferred.md](../31-deferred.md#ui-parity)).                                                                                | `DEFERRED` |
| D10 | Cross-installation presence (M9)                           | After M1–M5 land locally.                                                                                                                 | `DECIDED`  |

## 7. Not doing

1. Screen or video sharing (Tuple, huddles): page-state follow covers the pairing need without a media stack.
2. Merge dialogs: conflicts stay structural (single authority, per-field LWW, CRDT for text).
3. Mirroring another person's layout.
