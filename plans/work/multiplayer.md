> Status (2026-12-06): M1–M3 built; M4 (guest-clean thread), M5 (approval receipt), M6 (approval binding), M7 (people
> comments on a message, `plugins/comments`), M8 (commenter role, Comment bar, Share, guest-clean chrome) and M9 (the
> shared composer's etiquette: one send per revision, Queue for the agent, the inline steer guard) built 2026-12-06, and
> M10 (the inbox's For you / Needs action / Agents, approvals only to their deciders, a guest's seat naming the thread's
> agent) the same day. The web design is
> §8, the slices from M6 on are §9, decisions §6 and §10. Research: [multiplayer-web-2026-12-06](../../docs/research/multiplayer-web-2026-12-06.md).
> Resume here: §9 M11 (coloured avatars + presence on rows).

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
M1–M3 shipped as above; the rows from M4 on are superseded by §9 (2026-12-06 council order).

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

## 8. The web design (2026-12-06, after two outside rounds and a council)

Process and every answer: [multiplayer-web-2026-12-06](../../docs/research/multiplayer-web-2026-12-06.md). One thread,
three people (owner Sam at 1280 px, member Lee at 1280 px, viewer Guest 2 at 390 px) and two agents (Builder, Tester).

### 8.1 What each person sees

| Region               | Owner (Sam)                                                                                         | Member (Lee)                                                                          | Viewer / commenter (Guest 2, phone)                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Thread header        | "N watching" avatars (palette colour + initials), agents as square glyphs; Share; run state          | same, no Share unless `manage`                                                         | same avatars (44 px chip); no Share                                                                  |
| Timeline             | messages with authors, tool calls, approvals; comment counts on messages                             | same                                                                                  | same, read-only; commenter gets Comment on a message                                                 |
| Approval             | Reject / Approve; after anyone answers: "Approved by Lee" (M5)                                       | same (holds `approve`)                                                                | "Waiting for approval", then the receipt (M4, M5)                                                    |
| Composer             | shared draft, named carets, "Lee is typing"; while a run runs the primary action is "Queue for Builder"; Steer explicit | same; a steer right after Sam sent asks inline "Sam sent 6 s ago · Steer anyway / Queue" | "View only" line (M4); commenter: a Comment bar                                                      |
| Thread list          | (later) up to 3 avatars per occupied row, typing dot                                                 | same                                                                                  | only the invited thread                                                                              |
| Inbox                | For you (mentions, replies) · Needs action (approvals you may decide) · Agents                       | same                                                                                  | For you only                                                                                         |

### 8.2 Presence and cursors

1. One fixed 8-colour palette, contrast-checked in light and dark, picked from the participant id (tldraw's presence
   colours); initials always drawn, so colour is never the only cue. The participants plugin already stores a stable
   avatar colour: the palette maps onto it.
2. Carets stay on shared surfaces only (composer draft, spaces pages, plan drafts: M7 of the old table). No cursors in
   the timeline: a reading place is a message, shown in the header popover ("Bea · message 12").
3. Thread rows show presence last (§9 M11): all three council seats ranked it lowest. "Hide where I am" hides the
   person from rows and typing dots as well as the header.

### 8.3 Follow and observe

Built (M2): click an avatar to follow; your own key or scroll stops it with Resume. Next: "Present" (Figma Spotlight,
Live Share Focus) offers everyone a banner "Sam is presenting · Follow / Ignore" (D7: never forced). Following an agent
follows its current tool call once runs publish one (needs a presence seam in the agent loop).

### 8.4 Comments and mentions

1. A `comments` plugin (D4): a comment thread anchored by `{ kind: message | toolCall | diffLine | planStep, id,
   excerpt, rev }`; v1 anchors messages only (council, 3/3). Replies, Resolve, @mention.
2. People-only by construction: stored outside thread messages; the agent context builder never reads them (enforced
   server-side, tested). "Quote in message" stages the comment in the person's own next message, privately, never in
   the shared draft (Sol: another collaborator could send it first).
3. Entry: a Comment action in the message's `timeline.message.meta` slot (hover/focus on desktop, the touch action
   menu on phone), a count when comments exist (visible without hover); a popover on desktop, a full-width sheet on
   phone, excerpt on top, focus back to the message on close.
4. An edited or forked message marks the comment Outdated and keeps its excerpt (GitHub).
5. @agent in a comment does nothing by design; the box says People only.

### 8.5 Shared composer etiquette

D8 stands (shared draft, each send attributed). Added: while a run runs the primary button names what happens ("Queue
for Builder"), Steer stays explicit and needs the `steer` right; the server accepts one send per draft revision (a
double press is one message, both typists see the same receipt); a steer right after someone else's send or edit asks
inline, never a modal; a send whose revision holds Lee's text reads "Sent by Sam · with Lee" (D19).

### 8.6 Roles and permissions UX

1. Presets viewer / commenter / member / owner (D5 adds `comment` between `read` and `queue`).
2. The page offers only what the person may do (M4): rights read with `threads.access`, so no refused control is ever
   drawn; unknown rights (no members plugin) refuse nothing on the page and the server decides.
3. Share in the thread header (Google Docs' share dialog): people with role, effective rights and where they come from,
   last seen and live dot, Remove (confirm; ends the session now and asks what to do with that person's queued
   messages), guests grouped, links with role, expiry and Revoke.
4. Human-only, never an agent tool: approve, reject, send to the agent, invite, change a role, remove.
5. An owner-readable audit line for approvals, removals, steers and role changes (Linear's activity; old M8).

### 8.7 Notifications and inbox

For you (mentions, replies to your comments) · Needs action (approvals in threads where you hold `approve` and you own
it, were mentioned or flagged; cleared for everyone once decided) · Agents (finished, errors). The badge counts For you
and Needs action. Each row opens at its anchor. Out-of-app delivery reuses the inbox's push and desktop channels.

### 8.8 Phone

An invitation opens on its thread (built) and, once anchors exist, on its anchor; an approval the person may decide
shows the agent, the command and the working directory with 44 px Approve / Reject, bound to the request id (a changed
request reads "Changed, review again"); the receipt replaces the buttons (M5). A viewer reads "View only" (M4), a
commenter gets a Comment bar, comments open as sheets.

## 9. Slices from M6 (failing test first for each)

| #   | Slice                                    | Failing-first test                                                                                                                                  | Status         |
| --- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| M4  | Guest-clean thread                       | `apps/web/test/guest-thread.effect.test.ts`, `members-viewer.system.test.ts` (viewer: View only, no Approve, no alert)                             | built 12-06    |
| M5  | Everyone reads who answered an approval  | `plugins/runs/test/answered-by.test.ts`, `run-control.effect.test.ts`, `multiplayer-approval.system.test.ts`                                        | built 12-06    |
| M6  | Approval bound to its request        | `plugins/runs/test/approval-request.test.ts` (a digest of tool, arguments and cwd; a changed request is refused `ApprovalChanged`, nothing recorded), `run-control.effect.test.ts` (Approve carries the digest, "Changed, review again", agent · cwd on the card), `multiplayer-approval.system.test.ts` (viewer redacted at 390, owner approves at 1280). The thread row stops waiting the moment anyone answers (`turn-steps.test.ts`: the run lifecycle's `answered`, not the turn's next step) | built 12-06 (lead) |
| M7  | People comments on a message + mentions  | unit: a comment never appears in the agent's context (`agent.context` of the thread); two-browser: Lee comments, Sam's For you lists it, Resolve. Built: `plugins/comments/test/comments.test.ts`, `members/test/comments.test.ts` (commenter writes, viewer refused), `inbox/test/inbox.test.ts` (comment mention row), `comments/test/ui.effect.test.ts`, `apps/web/test/comments.system.test.ts` (commenter guest at 390 comments `@Sam`, owner at 1280 reads the count and the mention, resolves, the guest reads "Resolved by Sam") | built 12-06    |
| M8  | Commenter role + Share sheet             | denial per op family for `comment`; browser: a commenter sees Comment and no composer; Remove ends the guest's session; no New thread / + for a guest. Built: `members/test/commenter.test.ts` (a built-in `commenter` role; an organization and an invitation commenter are refused every queue, steer, approve and manage operation), `comments/test/bar.effect.test.ts` and `guest-thread.effect.test.ts` (the Comment bar replaces `core:reader` only for `reader=comment`; `GuestPage`), `docklayout/test/tab-strip.test.ts` (`newTab: false`), `layout-url.test.ts` (the invitation takes the blank tab), `invites/test/share.effect.test.ts`, `apps/web/test/multiplayer-share.system.test.ts` (Lee at 390 comments from the bar with no composer, `+` or New thread; Sam at 1280 removes her from Share and her page shows the sign-in screen) | built 12-06    |
| M9  | Composer: Queue for <agent>, one send per revision, inline steer guard | unit: two sends of one draft revision → one message; browser: Lee's steer after Sam changed the draft asks inline. Built: `drafts/test/claim.test.ts` (the first claim of a revision wins, across two processes too; the winner's second press and the other person's are told who sent it), `apps/web/test/thread-view-multiplayer.test.ts` (every send path of a shared composer claims its revision, a lost claim sends nothing and reads "Sent by Lee"; another person's turn is followed, so the seat reads "Queue for Builder"; a steer after another person's send or edit holds for Steer anyway / Queue, never for one's own, an agent's or a snapshot's), `docklayout/test/tab-strip.test.ts` (no Add to the sidebar `+` for a guest, rail or phone switcher), `apps/web/test/multiplayer-composer.system.test.ts` (Lee at 390 queues for maocode on Sam's turn and is asked "Sam sent just now"; Sam at 1280 is asked "Lee changed the draft just now"; both press Queue on one revision and the queue holds it once) | built 12-06    |
| M10 | Inbox For you / Needs action / Agents    | unit: an approval reaches only eligible deciders and clears for all once answered. Built: `members/test/notification-audience.test.ts` (Deciders: the creator, the starter and shares holding `approve`, never a viewer, a bystander member or a guest), `inbox/test/audience.test.ts` (the inbox asks Deciders with the starter and rows reach only them; Bob's answer clears every row; a refusal leaves the ask with the starter and creator), `inbox/test/inbox.test.ts` (the three views split the inbox by kind, `inbox.counts` names each tab), `inbox/test/bell.effect.test.ts` (three tabs with counts; the pill counts For you + Needs action, an Agents-only inbox rings nothing), `agent-loop/test/agent-of-thread.test.ts` and `apps/web/test/thread-view-multiplayer.test.ts` (M9 leftover: a guest's seat reads "Queue for Builder" from `agents.ofThread` and sends no agent), `apps/web/test/multiplayer-approval.system.test.ts` (Sam at 1280 and Lee at 390, shared with approve, find the ask in Needs action with Lee's pill in danger; Carol, read only, never; Sam's approval empties Lee's open tab), `inbox-popover.system.test.ts` (finished turns wait in Agents without a pill) | built 12-06    |
| M11 | Coloured avatars + presence on rows      | unit: `presence.overview` lists only readable threads and never hidden people; browser: Lee's avatar on the row Sam sees                          | open           |
| M12 | Present (spotlight)                      | two-browser: Lee accepts Sam's banner and follows across two threads                                                                                | open           |
| M13 | Comment anchors on diff lines and tool calls | unit: an edited line marks the comment Outdated with its excerpt                                                                               | open           |

Not this round: the thread row lagging the receipt, the owner's name when no profile names it, removing one guest of a
link for anyone (Remove revokes the whole link, D29), the side views (VCS graph, Usage) a guest's page still lists
elsewhere though its ceiling refuses their reads (M9 took the Add to the sidebar `+` away), and "with Lee" on a co-typed
send (D19, D31).

## 10. Decisions (2026-12-06)

| #   | Question                               | Decision                                                                                                 | Status    |
| --- | -------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------- |
| D11 | First two slices                       | Guest-clean thread, then the approval receipt (council 3/3)                                              | `DECIDED` |
| D12 | Comment anchors in v1                  | Messages only, with a generic anchor shape (council 3/3)                                                 | `DECIDED` |
| D13 | A driver lease or private drafts       | No: D8's shared draft stays; Queue by default while a run runs, explicit Steer (both outside agents dropped the lease in round 2) | `DECIDED` |
| D14 | Rights on the page                     | The page draws only what `threads.access` allows; unknown rights refuse nothing (M4)                     | `DECIDED` |
| D15 | Who learns who approved                | Everyone watching, from the lifecycle event's `answered`; the receipt outlives the turn (M5)            | `DECIDED` |
| D16 | Viewer Flag on approvals               | No: viewers stay read-only, a commenter's comment is the flag (council round 2, 3/3)                     | `DECIDED` |
| D17 | Default role of an invitation          | A named person → commenter, a link for anyone → viewer (Opus's answer: least privilege for links; Flash said commenter, Sol viewer). `invites.create` takes no role by default; the Invite sheet's role follows the target until picked; the `comment` right exists, no operation needs it until M7. Lead, 2026-12-06, owner to confirm | `DECIDED` |
| D18 | Steer guard trigger                    | "The draft or the run changed since you read" (a revision token), not a timer (council round 2, 3/3)  | `DECIDED` |
| D19 | "Sent by Sam · with Lee" on co-typed sends | Yes, only when Lee's text is in the sent revision; two names then "+N" (council round 2, 3/3)     | `DECIDED` |
| D20 | Presence on thread rows                | Last (council 3/3); Flash would cut it for now                                                           | `DECIDED` |
| D21 | Approval binding before comments       | Yes: Share widens who approves, so a decision binds to the request shown first (council round 2, 3/3)    | `DECIDED` |
| D22 | Tool arguments on a viewer's approval card | Redacted for anyone without `approve` (`[redacted:arguments]` and "Arguments hidden — you can't approve this"); owner and approvers read them (Opus and Flash: they may hold secrets). Not yet closed: the timeline's tool rows and the `agent.events` / `messages.watch` streams still carry the same arguments to a viewer; server-side redaction for callers without `approve` is the follow-up (closed by D24). Lead, 2026-12-06, owner to confirm | `DECIDED` |
| D23 | Receipt name                           | Store a name snapshot with the id so a rename never rewrites history; keep each decision in the transcript | `DECIDED` |
| D24 | Tool arguments on the wire to a non-approver | Redacted on the server (lead, 2026-12-06, security): a caller without `approve` on the thread reads every tool call's arguments as `[redacted:arguments]` and its result as `[redacted:result]` on `messages.list`/`watch`, `threads.export`, `agent.events`, `agent.context`, `runs.get`/`record` and a failed tool step's text in `runs.timeline` (so `runs.inspect`, now guarded `read`, too), on every channel, since web, MCP and CLI all call them as that caller. One function (`redactToolContent`, threads contracts) applied by the members plugin's finalize contributions; members off means no rights and no redaction (single user). Owners and approvers read them whole, and so does a turn's own prompt: it reads its history under `PromptRead`, an in-process fiber flag no server, MCP or CLI caller can set, so the model sees the thread as stored even when the person who started the turn may not approve; an agent acting for a viewer reads what the viewer reads. An unscoped `agent.events` feed now decides each delivery on the thread its event names, and `threads.fork` copies what its caller reads (`messages.list` as that caller), so a viewer's fork holds the redacted calls. Proof: `members/test/tool-redaction.test.ts`, `multiplayer-approval.system.test.ts` (the viewer's raw frames and bodies never hold the planted value; the owner's do). Left as is: traces keep identity attributes only, and a guard's reason is free text a plugin writes | `DECIDED` |
| D25 | Every approval path bound (M6)          | `mao runs approve` is its own command: it shows `tool for agent in cwd` and the reason, asks (`--yes` on a pipe), and sends the digest it showed; a plan gate asks with a request (`plans.step`: plan, step, attempt, reason) and `plans.approve` takes the digest read, else binds to the gate whose approvers it checked; the TUI card, the palette's Approve, ACP and the headless turn send the digest of the call they decided on. Not bound: the REPL's `/approve` (it answers whatever waits now) | `DECIDED` |
| D27 | How M7 is wired                         | Mentions reach the inbox through its `observe` of `comments.add` (`whenLoaded`), the same resolver and `mentioned` kind as a message's, because the neutral `notify.publish` maps only severities and has no mention kind; the timeline hands the meta slot the message's words (`excerpt`), so the popover shows them before the first comment; a meta item marked `data-meta-pinned` keeps the row's actions visible without hover (the open-comment count); `comments.*` join `@default` and the guest ceiling, the members guard deciding `read`/`comment` per grant. Left for later: reply notifications, "Quote in message", editing a comment, anchors beyond messages (M13) | `DECIDED` |
| D26 | The call's main target on the card     | Under "agent · cwd", the line the tool's declared view draws (`{input.path}`, `{input.command}`), in mono, as Claude Code's prompt leads with the command; only for a decider, since a non-approver's call arrives redacted (D24) and the card draws none | `DECIDED` |
| D28 | The commenter's place in the composer (M8) | A Comment bar where the composer would be (GitHub Mobile's sticky Comment bar, Google Docs' commenter): one field that comments on the thread's latest message, read at send time. The shell keeps its reader line as a core item (`core:reader`) and passes the thread regions a `reader` param (`comment`, `view`, or empty for a sender); the comments plugin's item replaces `core:reader` only when `reader` is `comment`, so with comments off a commenter reads View only. A `commenter` built-in role joins members (D5): read and comment, refused the queue, steer, approve and manage families | `DECIDED` |
| D29 | What Remove does in Share (M8)          | A person: `threads.unshare` takes their grant (a team role may still let them in, the dialog says so). A guest: `invites.revoke` of their invitation, which takes the grant first and ends its browser sessions, so the guest's page gives way to the sign-in screen within its 5 s session watch. Removing one guest of a link for anyone revokes the link for all of them; one guest alone needs a per-participant `web.guestRevoke`, not built. Share is drawn only for `manage`, kept on a phone header, and names people by `participants.resolve` | `DECIDED` |
| D31 | One send per revision (M9)              | `drafts.claim { draftId, seq, text }`: the page claims the draft's log position its editor saw and the text it sends before any send, steer or queue leaves; a `draft_claims` primary key lets the first claim win across processes, and every later one (the winner's own double press included) answers who sent it, so that page sends nothing and reads "Sent by Lee". Another text at the same position is another revision, so an edit still in flight never swallows a send. A server without the drafts plugin answers nothing and the page sends anyway (a duplicate at worst, never a lost message). Members decide it as `queue`. "With Lee" (D19) waits for edit authorship in the drafts log | `DECIDED` |
| D32 | Queue for whom, and when (M9)           | Every page follows a turn of its thread as soon as the turn's first step reaches it (`agent.events` `StepStarted` with a new run id), whoever started it, so Enter queues while anyone's turn runs and Stop reaches it; the seat names the thread's agent by its directory name ("Queue for Builder (Enter)", Sol's "Queue for Finch"), the id when it has none | `DECIDED` |
| D33 | The steer guard (M9, D18 made concrete) | "Changed since you read" is the newest input another person made since this page last sent, steered or queued: a message they posted (live, never a snapshot, never an agent's or one's own) or an edit of the shared draft that left text in it (named after the caret that moved last; a cleared draft is someone's send). A steer or an interrupting send of a shared composer with such an input holds on an inline line above the card ("Sam sent just now · Steer anyway · Queue", Linear's changed-while-editing bar, never a modal), the draft kept; Steer anyway sends as first asked (next step or now) and Queue queues. A local composer never asks | `DECIDED` |
| D34 | A member guest's queue (M9)            | A member invitation's guest may queue on its thread: `agent.queue.*` joins the `@guest` ceiling, and the members guard checks every queue call against the thread (read to list, `queue` to add, remove and move, `steer` to send one now), for an organization member too, which no check reached before. A commenter or viewer guest is still refused. Lead, 2026-12-06 | `DECIDED` |
| D35 | Who Needs action asks (M10)            | A `Deciders { thread, starter }` notification audience, resolved by membership: the thread's creator, the person whose turn asks and the people it is shared with, each only while the guard lets them approve there (`runs.approve`). Not every reader (a viewer reads the receipt), not an organization member with no stake, never a guest (no inbox). The inbox asks it in-process with the transport caller's grant cleared; no resolver or a refusal keeps today's starter + creator. Mentioned or flagged people (§8.7) wait for a mention-to-approve rule | `DECIDED` |
| D36 | The inbox's tabs and badge (M10)        | For you (mentions, notices) · Needs action (approvals) · Agents (finished, failed), each kind in exactly one tab (`inboxTabs`), as `inbox.list` views with unread counts in `inbox.counts`; the bell opens on For you and its pill counts For you + Needs action, so a finished run never rings it (danger while Needs action holds one). A reader of the open thread already has its rows read, so the pill stays off for the person watching | `DECIDED` |
| D37 | A reader names the thread's agent (M9 leftover) | `agents.ofThread { thread }` answers the agent a thread's next turn runs when the caller names none (its own, else the default) with id, name, glyph and tone only, guarded `read`, in `@ui` and the `@guest` ceiling; a page that may not list the agents names none on send, so the server runs the thread's own | `DECIDED` |
| D38 | Thread replay and a shared playhead (owner, 2026-12-06) | A Replay mode on the thread panel: a scrubber over `threads.replay` markers (turns, tool spans, edits, model switches, approvals) folded from the thread's own messages read through `messages.list` as the viewer, frozen at open (`through`), the transcript drawn at `seq <= marker`, the playhead `?at=<marker id>` in the URL, the composer replaced by the dock (read-only). Together: the presenter's presence focus is `{ panel: 'replay', anchor }`; a follower seeks with it, a local seek detaches, Rejoin returns; a marker the follower cannot read moves nothing. One player: the `.maoreplay` page draws the same scrubber. Research and council: docs/research/thread-replay-2026-12-06.md | `DECIDED` |
| D39 | Share defaults and faces (lead for the owner, 2026-12-06) | A share's approval right follows its role by default (an approver role approves, a viewer or commenter never), not a separate per-share toggle; people show as circles with their initials and colour, agents as squares with their glyph, in Share, presence and rows alike. A link's expiry and reset are deferred ([31](../31-deferred.md)) | `DECIDED` |
| D40 | Replay defaults and carets (lead for the owner, 2026-12-06) | Replay's skip idle is on by default (idle gaps fold into a band, Play jumps across; Flash's band, against Sol's off); on a phone the marker filters open in a sheet, not inline. A remote caret that jumps to another line teleports; it glides only along its line (`mrlmrmqt`'s spline stays for same-line moves). Closes the open question of `docs/research/web-tti-cursors-2026-12-06.md` decision 4 | `DECIDED` |
| D43 | Share links (owner, 2026-12-06) | With General access set to Restricted, Copy link copies the thread's own address (only people already on the thread can open it). The server keeps a link's code so the Share sheet lists existing links with their role and a Copy button after a reload, and **Reset link** replaces the code and ends the sessions opened through the old one. Expiry and access requests stay in [31](../31-deferred.md). | `DECIDED`, not built |
| D30 | A guest's chrome (M8)                   | An invitation's guest (`guest:<invite>:<n>`) gets no New thread (sidebar head, drawer, empty main), palette row, tab-strip `+` or blank New thread tab: its `@guest` ceiling never holds `threads.create`. Read from the page's participant once (`GuestPage`), not from a per-page exposure list, which the page does not have yet | `DECIDED` |
