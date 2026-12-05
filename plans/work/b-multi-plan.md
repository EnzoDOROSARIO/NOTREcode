# Multiplayer M1–M3: executor plan (2026-12-05)

Source of intent: [multiplayer.md](multiplayer.md) §5 M1–M3, §6 D1–D3, D6 (`DECIDED`). Landing order: S1 → S2 (M3),
S3 → S4 (M1), S5 (M2). Each slice is one described jj revision with its failing-first test written first. New ops
follow 00-rules 8 (pinned lists, exposure groups, `node --run regen`). Multi-file and browser runs go through
`remote-test.sh`; local runs are single files only.

## Findings that shape the plan

1. **The race is real and wider than "two approvals".** `answer` in `plugins/runs/src/runs-plugin.ts:974` records the
   signal as `${kind}:${key}:${approvalRequests}`. Two approvals collide on one id (second gets `recorded: false`, but
   no winner). An approve and a reject get **different** ids: both return `recorded: true`, `applySignal` (`:366`)
   applies whichever `pendingSignals` orders first and silently drops the other. The loser is told it won.
2. The settled path (`:982`, `findActivity`) also returns `recorded: false` with no winner.
3. The decision already carries `by` (`ApprovalDecision`, `plugins/runs/src/approval.ts`); the signal payload has `by`.
4. Web answers through `AnswerApproval` in `apps/web/src/web/shell/thread/run-control-part.ts:53`; the palette and
   `page.approval.approve` (`shell-actions.ts:686`) reach the same update. The card is `views/run-control-component.ts`.
5. Presence leases are per thread and read-gated by `threads.get` as the caller (`plugins/presence/src/plugin.ts:149`).
   No `focus`; `presence.changed` emits only on join/leave/expire. The chip is `plugins/presence/ui/watching.js`
   (slot `thread.header.actions`, props `{ threadId }`).
6. Share links render a server snapshot via `threads.get` as the link creator (`plugins/share-links/src/plugin.ts:197`);
   they never call presence. D1 "never share-link viewers" is kept by proving that stays true, not by a new guard.
7. The web does not resolve participant names today; `participants.resolve` (page of ids → profiles) exists.
8. ⚠ Unverified: which seam sees an agent's current tool call (`tools.call` in `plugins/mcp/src/contracts.ts:196` or
   agent-loop's scheduler). S3 step 1 is to find it; agent focus degrades to "working" without it.

## S1 — `fix(runs): one answer per approval wait; the loser learns the winner` (M3 server)

Files: `plugins/runs/src/contracts.ts` (new `Answered` output for `runs.approve`/`runs.reject`),
`plugins/runs/src/runs-plugin.ts` (`answer`), `plugins/runs/src/journal.ts` (read one signal by id),
`plugins/runs/test/runs.test.ts`, regen `packages/sdk/src/generated/*`, CLI line in `apps/cli` where `runs approve`
renders (find with `ast-outline grep runsApprove apps/cli/src`).

Failing-first test (`runs.test.ts`, new `describe('approval race')`):
1. Park a run on an approval. Run `runs.approve` as `alice` and `runs.reject` as `bob` concurrently
   (`Effect.all(..., { concurrency: 'unbounded' })`, each `withInvocation`). Assert exactly one `recorded: true`; the
   other has `recorded: false` and `decision: { kind, by }` equal to the winner's; the run state follows the winner.
   Fails today: both are `recorded: true`.
2. Same with two approvals: loser gets `decision.by === 'alice'` (fails today: no `decision`).
3. After the run moved on, a late `runs.approve` gets `recorded: false` with the journaled decision (settled path).

Behaviour:
1. Signal id becomes `answer:${key}:${approvalRequests}` for both kinds: `INSERT OR IGNORE` makes the first answer win,
   idempotent on the approval (D6). `applySignal` is unchanged (it reads `kind` from the row).
2. Output `{ recorded, run, decision: NullOr({ kind: 'approve' | 'reject', by, at }) }`: on `recorded: true` it is the
   caller's own decision; on `false` it is read from the stored signal or, once settled, `decisionOf(key)`.
3. `RunStateConflict` stays for "not waiting for this approval" (no decision exists). The inbox observers
   (`plugins/inbox/src/plugin.ts:1001`) keep reading `output.run`.
4. CLI: `Already approved by <name> — nothing changed.` (exit 0; the run is where the winner sent it).

## S2 — `feat(web): "Already approved by <name>" on the run card` (M3 web)

Files: `apps/web/src/web/shell/thread/run-control-part.ts` (`Answered` carries `recorded` and `decision`; model gains
`decided: NullOr({ kind, name })`), `apps/web/src/web/views/run-control-component.ts` (+ `run-control-facts.ts`),
`apps/web/test/run-control.effect.test.ts`, `apps/web/test/run-control-phone.effect.test.ts`; two-client proof
`apps/web/test/approval-race.system.test.ts` (remote).

Failing-first test (`run-control.effect.test.ts`): feed `Answered({ recorded: false, decision: approve by alice })`
with profile `Alice`; assert the card shows `Already approved by Alice`, has no Approve/Reject buttons, and the line has
`role="status"`. Fails today: `Answered` clears the card with no attribution.

Behaviour:
1. Name: `AnswerApproval` calls `participants.resolve([by])` after a lost race; when the plugin is off or fails, the id
   is the name (generic rendering). Reject says `Already rejected by <name>`. Own win: unchanged.
2. The line replaces the button row in place (same height, `fg.muted`, no new colour); it clears when the next
   lifecycle event arrives. Palette/`page.approval.approve` show the same line (same update).
3. UX refs: Slack interactive approvals (buttons replaced by "Approved by @x"), GitHub review state chips, DSH
   user-questions card collapsing to its answer. Card styling only; no layout change.
4. Screenshots desktop 1280 + phone 390 from `run-control-phone.effect.test.ts` with `MAOCODE_SCREENSHOTS=1`; look at both.

## S3 — `feat(presence): publish where each watcher is, hideable` (M1 server)

Files: `plugins/presence/src/contracts.ts`, `store.ts` (column `focus TEXT`, table `presence_prefs(participant,
share_where)`; pre-release: reshape the create step in place), `plugin.ts`, `settings.ts` (no new option),
`plugins/presence/test/presence.test.ts`, pinned lists for the two new ops.

Failing-first tests (`presence.test.ts`):
1. Alice `presence.watch({ thread, focus: { panel: 'thread', anchor: 'msg-12' } })`; Bob's `presence.list` shows
   Alice's `focus`. A focus change alone makes `presence.changed` emit (today a renewed heartbeat sends nothing).
2. `presence.setVisibility({ where: false })` as Alice → Bob sees `focus: null` for every session of Alice; she is still
   listed (the inbox's "attended" logic keeps working). `presence.visibility` reads it back.
3. Carol without read access on a members-private thread gets `PresenceDenied` from list/changed (existing guard,
   asserted with a focus present so the focus never leaks).
4. `plugins/share-links/test/*`: fetching a share snapshot invokes no `presence.*` op (an `observe` counter stays 0).

Behaviour:
1. `Focus = { panel: string ≤ 40 (panel kind), anchor: NullOr(string ≤ 200) (message or tool-call id) }`, scoped to
   the lease's thread, so the thread read right is the only gate (D1). Non-thread panels publish nothing in M1.
2. `Watcher.focus: NullOr(Focus)`; `stale` is the existing idle fade.
3. New ops: `presence.setVisibility` (mutation, "runs only when the user asked"), `presence.visibility` (query). Stored
   per participant, server-side, so it holds across devices and channels.
4. Agent watchers: `focus.anchor` = the run's in-flight tool call id from the seam found in Finding 8; none → null.

## S4 — `feat(web): presence chip says where people and agents are` (M1 web)

Files: `plugins/presence/ui/watching.js`, the thread header slot props in
`apps/web/src/web/shell/thread/thread-panel-part.ts` (topmost visible message/tool id as `anchor`, debounced 1 s,
only while the tab is visible), `plugins/presence/test/watching-ui.test.ts`.

Failing-first test (`watching-ui.test.ts`): two watchers with focus → avatar title and popover row read
`Alice · message 12` / `edit · foo.ts` for an agent; a stale one has the faded style; the popover has a
`Hide where I am` switch that calls `presence.setVisibility`. Fails today: no focus rendered.

Behaviour: avatar stack (3 + `+N`), faded when stale (Notion), title = where (Figma/Linear avatars on the object).
Popover rows are buttons (44 px on phone) that S5 turns into Follow. Screenshots 1280 + 390 via the same test file.
Thread-list live avatars and the TUI header stay as today: record both in `plans/31-deferred.md`.

## S5 — `feat(web): follow a person or an agent run` (M2)

Files: `plugins/presence/src/contracts.ts` + `plugin.ts` (subscription `presence.whereabouts { participant }`: that
participant's latest focus across threads the **caller** can read; unreadable threads are skipped, never named),
`apps/web/src/web/shell-actions.ts` + `ui-control/commands.ts` (`presence.follow { participant }`,
`presence.unfollow`; specs `affects: [Place, 'follow']`), shell model `following: NullOr({ participant, name })`,
`plugins/presence/ui/watching.js` (row click / `F` → follow), tests below.

Failing-first tests:
1. `presence.test.ts`: Alice focuses thread A then B; Bob's `whereabouts(alice)` yields A then B; Alice on a thread
   Bob cannot read yields nothing for it.
2. Web effect test of the shell update (next to `apps/web/test/url-state-views.test.ts` style): `Follow` + a
   whereabouts event → `thread.open` into the focused panel (no new split, `layout.panels` unchanged) and
   `timeline.tool.reveal` / message scroll for the anchor; a key, wheel or pointer event in the panel → `following`
   null and toast `Stopped following Alice` with `Resume`.
3. Remote two-browser `apps/web/test/follow.system.test.ts`: B follows A, A scrolls to message 40, B shows 40; follow a
   `run:<id>` watcher, B's composer stays its own (D3 read-only).

Behaviour: D2 (thread, panel, scroll only; never layout), D3 (`run:<id>` uses the same command), D7 (no force-follow).
Follow state is transient: not in the URL. Palette rows `Follow <name>` from the focused thread's watchers. UX refs:
Figma observation mode (any own input stops it), Zed follow, VS Code Live Share follow, Notion click-avatar-to-jump.

## Planner decisions for the lead to confirm

1. P1: hiding (D1) hides *where*, not *who*: the avatar stays so "attended" and inbox quieting keep working.
2. P2: M1 publishes thread-scoped focus only; other panel kinds (settings, plans) wait for a per-panel read rule.
3. P3: S2 attributes the loser only; "Approved by Alice" for passive viewers, queue authors and steer lines (rest of
   M3) need the lifecycle event to carry `by` and land as a follow-up slice.
4. P4: names resolve in the web from `participants.resolve`, falling back to the id.
