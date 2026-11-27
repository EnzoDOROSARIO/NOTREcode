> Status (2026-11-27): **In progress**. No new neutral-contract or center chunk confirmed on main; wkosktnp and uswuwovo are the pre-existing category routing and Web Push implementation.

# notifications — one notification center (contract, channels, surfaces, state, retention, writer migration)

User 2026-11-27: "We need to think of making a proper notification center; that will make it easier in the future to
create, read and handle notifications of any kind." Base `main@origin` = de89f9e4 (planner workspace
`agent-p-notifications`, read only). Builds on `.tmp/plans/notify.md` (categories + web push, landed: `categories.ts`,
`web-push/`). Coordinates with x-web-ask-access (in flight on `plugins/web-app`, writes `notifications.send`).

## 1. Goal and measured evidence (de89f9e4)

1. **Kind is 5 literals, meaning lives in text.** `AttentionKind = needsApproval|failed|mentioned|finished|notification`
   (`plugins/inbox/src/contracts.ts:10`). Every plugin writer uses `notification` + free `title/body` + optional
   `source {kind,id}`; nothing a UI can render or act on.
2. **No actions.** An approval row carries `runId`; the UI must know to call `runs.approve`. The ask-access row
   (x-web-ask-access, `plugins/web-app/src/plugin.ts notifyOwner`) puts `mao web requests approve <id>` in the body.
3. **No dedupe for writers.** `notifications.send` uses `dedupeKey: notification:<uuid>` (`plugin.ts:465`): a health
   streak, a budget crossing twice or a repeated server-client each stack a new row. Only run and mention rows dedupe.
4. **Lifecycle = unread/read.** No archive, snooze, resolve-by-producer (only run rows get removed, `plugin.ts:265`),
   expiry, or grouping. `inbox.markRead/markAllRead` are the only state changes.
5. **Audience is one participant, chosen ad hoc per writer:** health → `local` (`observability/src/health-plugin.ts:33`),
   budgets → owner/caller/both (`budgets/src/engine.ts:300`), ask-access → configured owner, reviews/goals/questions →
   thread creator. No "owner", "team" or "thread participants" resolution.
6. **Preferences are installation-wide.** `inbox.categories` (first match by kind+source → channels+sound) and
   `desktopNotifications.kinds`; no per-participant prefs, no quiet hours, no TUI/terminal channel.
7. **Surfaces.** Web: thread-row badges only (`apps/web/src/web/views/thread-list.ts:249` watches `inbox.watch`), no
   bell, no panel. TUI: `ctrl+t` Inbox list + markRead (`apps/tui/src/app/commands.ts:137-141`, `view.ts:456`). CLI:
   hand-written `mao inbox` / `mao inbox read` (`apps/cli/src/commands/inbox.ts`, not exposure-generated). MCP:
   `inbox.markRead`, `inbox.markAllRead`, `notifications.send|categories|route`, `push.*` (`harness-exposures.ts:327,497-526`).
8. **No retention.** `inbox_items` (`store.ts:23`) is never pruned.
9. **A second inbox exists:** `agent-loop` questions keep `inbox_questions` and mirror a row via `notifications.send`
   (`agent-loop/src/questions.ts:282`); answering is a separate op.
10. **Writers today (11 + 4 OSC):** `notifications.send` ← budgets `engine.ts:315`, goals `plugin.ts:161`, reviews
    `reviews-plugin.ts:295`, questions `questions.ts:282`, integration-queue `plugin.ts:214`, server-clients
    `plugin.ts:129`, agent-mail `plugin.ts:466`, health `health-plugin.ts:85`, web-app ask-access (in flight);
    inbox-internal: run rows (`syncRun`), mentions (`observeMessage`). `notifications.terminal` ← processes
    `attention.ts:115`, shell `tools-core/src/shell.ts:75`, agent-runtimes `turn.ts:209`, web demo `demo-tool.ts:45`.
    **No writer yet** for: invites joined, team comments/steering, portals expiring, doctor, quota resets.
11. Baseline: not measured here (planner workspace has no `node_modules`). Executor A runs
    `pnpm exec vitest run plugins/inbox` first and records the count.

### Comparison (what we take)

| Product | Model | Take |
| --- | --- | --- |
| dshfiles `activity-timeline` `attention-api.ts` / `attention-model.ts` / `attention-store.ts` | severity `blocking/failed/ready/info`; subject `{kind,id,label}`; verbs (provider `Answer/Approve/Land/Retry/Resume` via `act`, inbox `Open/Done/Snooze/MuteSource`); choices; dedupeKey + fingerprint + occurrences; `resolve`/`reconcile` by provider; snooze until time **or until change**; Done reopens on change; views needs-you/other/snoozed/closed/muted; prune info + closed after retention + cap | **PORT** the model + transitions (pure, tested) |
| dshfiles `thread-sidebar` notification-history | 500-entry history, read/dismissed, `clear` with `confirm: true` | adopt the `confirm: true` clear |
| DSH `dsh-client-ui-account-notifications` | server-authored cards, ordered primary/secondary CTA buttons, displayed/dismissed reports | actions are ordered with a `primary` one |
| GitHub notifications | reason per row (review requested, mention, assigned…), Done/Save/Unsubscribe, group by repo, saved filters, per-thread subscription | `reason` = kind title; group by subject; filters in the URL; **mute a subject** |
| Linear inbox | per-issue grouping, snooze, archive, per-type × per-channel (desktop, mobile, email, Slack) prefs, delay-before-push | per-kind × per-channel prefs; **"push only if still unread after N s"** |
| macOS Notification Center | `threadIdentifier` grouping, categories with action buttons (text input), interruption levels passive/active/timeSensitive/critical, Focus (quiet hours) with time-sensitive breakthrough | `groupKey`; actions with an input; severity decides breakthrough in quiet hours |

Rejected: Novu, Knock, Courier, OneSignal (SaaS or server stacks; break "runs anywhere", own their storage).

### Adopt / port / build

1. **Adopt:** Effect Schema (kind payloads, action inputs), `effect/sql` + `migrate`, the inbox's `events-bus` topic
   (cross-process changes, unchanged), `DateTime.makeZoned`/`zoneMakeNamed` (quiet hours in the participant's zone),
   `Schedule` for the daily prune (pattern `plugins/runs/src/housekeeping.ts`), kernel `invokeEncoded` +
   `CurrentInvocation`/`CallerGrant` (action authz), exposures (CLI/MCP/palette from one declaration, rule 3).
2. **Port:** dshfiles attention model (transitions, fingerprint, snooze-until-change, resolve/reconcile, prune). Same
   author; keep a provenance comment `// ported from dshfiles plugins/@dshfiles/activity-timeline/src/attention-model.ts`.
   Web push + desktop delivery are already ported (notify.md).
3. **Build:** kind registry, typed actions with authz re-check, audience resolution (owner/team/thread), per-participant
   preferences + quiet hours, bell/panel, TUI actions, retention, writer migrations.

## 2. Design (DECIDED here unless in §9)

### 2.1 The contract a plugin uses

```ts
// plugins/inbox/src/center/contracts.ts (re-exported from '@maocode/inbox/contracts')
export const severities = ['blocking', 'failed', 'ready', 'info'] as const   // dshfiles; blocking+failed = "needs you"
export const Subject = Schema.Struct({            // what the row is about; the panel links it
  kind: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),  // thread, run, process, plugin, portal, budget, member, request, account…
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512)),
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  thread: Schema.optionalKey(Schema.String),        // so thread badges and `inbox.list {thread}` keep working
})
export const Audience = Schema.Union([
  Schema.TaggedStruct('Participant', { participant: ParticipantRef }),
  Schema.TaggedStruct('Caller', {}),                   // the human behind the invocation (humanBehind)
  Schema.TaggedStruct('Owner', {}),                    // installation owner(s): members.me installationOwner / runtime owner
  Schema.TaggedStruct('Team', { team: Schema.optionalKey(Schema.String), role: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('Thread', { thread: Schema.String, except: Schema.optionalKey(Schema.Array(Schema.String)) }), // creator + posters + share grantees
])
export const NotificationAction = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-zA-Z0-9-]{0,39}$/)),   // approve, deny, open, retry…
  label: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(40)),
  operation: Schema.String,                     // an operation id, run as the acting participant
  input: Schema.Unknown,                        // encoded input; merged with the user's `fields` and decoded by the target op
  fields: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, label: Schema.String, kind: Schema.Literals(['text','choice']), choices: Schema.optionalKey(Schema.Array(Schema.String)) }))),
  style: Schema.Literals(['primary', 'default', 'danger']),
  confirm: Schema.optionalKey(Schema.String),   // "Approve sign-in for 'Pixel 9'?" — every surface asks before running
  then: Schema.Literals(['resolve', 'archive', 'keep']),  // what the row does on success
})
export const Notification = Schema.Struct({     // one row = one recipient
  id, participant: ParticipantRef, kind: KindId, payload: Schema.Unknown /* validated by the kind */, severity,
  subject: Subject, title, body, url: NullOr, actions: Schema.Array(NotificationAction),
  groupKey: Schema.String, dedupeKey: Schema.String, fingerprint: Schema.String, occurrences: Int,
  status: Literals(['unread','read']), archivedAt: NullOr(Millis), snoozedUntil: NullOr(Millis), snoozeUntilChange: Boolean,
  resolvedAt: NullOr(Millis), resolution: NullOr(String /* "approved by alice" */), expiresAt: NullOr(Millis),
  createdAt, openedAt, updatedAt,
})
```

A kind is declared once, typed, in the writer's package, next to its contracts:

```ts
// plugins/inbox/src/center/kind.ts
export const defineNotificationKind = <P extends Schema.Top>(def: {
  id: `${string}.${string}`                       // owner plugin prefix: 'runs.approval', 'web.access-request'
  title: string                                   // the kind's name in settings ("Run approvals")
  payload: P
  severity: Severity
  render: (payload: P['Type']) => { title: string; body: string; url?: string }
  subject: (payload: P['Type']) => Subject
  actions?: (payload: P['Type']) => ReadonlyArray<NotificationAction>   // built with `action(op, input, …)`, typed below
  group?: (payload: P['Type']) => string          // default subject kind:id
  dedupe?: (payload: P['Type']) => string         // default: no merge
  expiresIn?: Duration.Input
  defaults?: { channels: ReadonlyArray<Channel>; sound: SoundName | null }
}) => NotificationKind<P>
/** Typed: the input must satisfy the target operation's input type at publish time. */
export const action = <I>(op: OperationDef<I, any, any, 'mutation'>, input: I, rest: { id; label; style?; confirm?; then? }): NotificationAction
/** Effect a writer calls; a no-op (debug log) when the inbox is not loaded, never fails the caller. */
export const notify = <P>(kind: NotificationKind<P>, input: { payload: P['Type']; audience: Audience }) => Effect<void, never, Kernel>
export const resolveNotification = (kind, dedupeKey, resolution?) => Effect<void, never, Kernel>
```

`notify` encodes the payload with the kind Schema, renders title/body/subject/actions/group/dedupe **on the writer's
side** (so the inbox never imports a writer, and rows stay readable after the writer plugin is unloaded), then calls
`notifications.publish`. Kinds are also announced to the center for settings and filters via
`contribute(notificationsKinds).around(...)` appending `{ id, title, severity, defaults, owner }` (no payload schema
crosses the kernel; JSON-schema of the payload is attached for MCP docs only).

### 2.2 Operations (inbox plugin; old ids kept as adapters until §6 completes)

| Op | Kind | Exposure | Notes |
| --- | --- | --- | --- |
| `notifications.publish` | mutation | Internal | `{ kind, audience, severity, subject, title, body, url?, actions, groupKey, dedupeKey?, fingerprint, expiresAt?, payload }`; fans out to recipients (`notifications.audience`), merges per recipient by `(participant, kind, dedupeKey)`: unchanged fingerprint → `occurrences+1`, no re-delivery; changed → reopen (clears archive/snooze-until-change/resolved), re-deliver. |
| `notifications.resolve` | mutation | Internal | `{ kind, dedupeKey, resolution? }` closes all recipients' rows (e.g. approved elsewhere). |
| `notifications.reconcile` | mutation | Internal | `{ kind, open: dedupeKey[] }`: rows of that kind not listed are resolved (writer restart). |
| `notifications.audience` | query | Internal | `Audience → ParticipantRef[]`. Default impl: Participant, Caller, Owner (`runtime.info` owner / `local`). `members` and `team` contribute `around` for Owner/Team/Thread. |
| `inbox.list` | query | Tool + CLI `mao inbox` | `{ view: 'needs-you'|'all'|'unread'|'snoozed'|'archived', kind?, severity?, subject?, thread?, group?: boolean, cursor?, limit }` → items (+ groups). `status` kept as alias. |
| `inbox.watch` | subscription | Internal | unchanged shape; `Upserted` carries the new row. |
| `inbox.counts` | query | Tool | + `blocking`, `snoozed`, `byKind` keyed by kind id. |
| `inbox.get` | query | Tool | one row (the caller's only). |
| `inbox.markRead` / `markUnread` / `markAllRead` | mutation | Tool + CLI | existing + `markUnread`. |
| `inbox.archive` / `inbox.unarchive` | mutation | Tool + CLI `mao inbox archive` | `{ ids }` or `{ kind?, thread?, all: true }`. |
| `inbox.snooze` | mutation | Tool + CLI `mao inbox snooze <id> --for 1h | --until <iso> | --until-change` | |
| `inbox.act` | mutation | Tool + CLI `mao inbox act <id> <action> [--field k=v]` | §2.3. |
| `inbox.mute` / `unmute` | mutation | Tool | mute a kind or a subject (GitHub "unsubscribe"): new rows still recorded, `status: read`, no channels. |
| `notifications.preferences` / `notifications.setPreference` | query/mutation | Tool + settings section | §2.4. |
| `notifications.channels` | query | Tool | available channels; each channel plugin `around`-appends `{ id, title, configured }`. |
| `notifications.prune` | mutation | `@admin` Tool | `{ confirm: true }`; §2.6. |
| `notifications.send` | mutation | Tool (kept) | becomes `notify(genericKind, …)` with kind `inbox.message`, audience Participant. Agents/users keep it. |
| `notifications.terminal` | mutation | Internal (kept) | becomes kind `process.osc` (payload `{ source, title, body }`), dedupe none, group `source.kind:source.id`. |

### 2.3 Actions: typed, re-authorized when run

`inbox.act { id, action, fields? }`:
1. Load the row **for the calling participant** (another participant's id → `InboxItemNotFound`, same text as unknown).
2. Row resolved/expired → `NotificationClosed { resolution, hint }` (no op runs).
3. `CallerGrant` (`packages/kernel/src/invocation.ts`) present and missing `action.operation` → `ActionNotAllowed`
   with the same text as an unexposed op (nested invokes do **not** re-check the transport exposure; we must).
4. `kernel.invokeEncoded(action.operation, { ...action.input, ...fields })` under the **current** invocation: the
   members policy and the target op's own checks (`runs.approve` claim, `web.approveAccess` owner check) decide. The
   center never grants anything.
5. Success → apply `then` (`resolve` with `resolution: "<label> by <participant>"`, fan-out to other recipients);
   failure → row unchanged, typed error returned with the target op's hint. One span `notification act`
   (`kind`, `action`, `operation`, outcome; no payload).
Writers whose state changes elsewhere (approved from the timeline) call `resolveNotification` themselves.

### 2.4 Delivery channels and preferences

1. Channels stay plugins observing `notifications.deliver`; its input becomes `{ item, channels, sound, urgent }`
   (computed by the center). Existing: `desktop` (`desktop-notifications.ts`), `push` (`web-push/plugin.ts`), `inApp`
   (unread badge). New: `terminal` — clients attached through the transport (TUI, `mao` REPL) receive the row on
   `inbox.watch` and ring OSC 9/777 + BEL locally; the channel only flags `ring: true` on the event. Email deferred.
2. Resolution order per (recipient, kind, channel): participant preference → installation `inbox.categories`
   (existing data, now matching `kind` ids or legacy `AttentionKind`) → kind `defaults` → `['inApp']`.
3. Preferences per participant in SQLite (`notification_preferences(participant, kind_pattern, channel, enabled)`,
   `kind_pattern` = exact id, `prefix.*` or `*`), plus `quiet_hours(participant, zone, from, to, days, breakthrough)`;
   synced to every client through the inbox bus (topic `inbox.preferences`).
4. Quiet hours: outside-app channels (desktop, push, terminal ring) are skipped unless severity ∈ `breakthrough`
   (default `['blocking']`); the row is always recorded. Zone from the participant's setting (IANA, `DateTime.zoneMakeNamed`).
5. Linear's delay: `push.delaySeconds` (default 0) — push only if the row is still unread then (desktop seen → no phone buzz).
   Implemented as a scoped fiber per row, cancelled on read; lost on restart (acceptable, documented).

### 2.5 Surfaces

1. **Web:** bell in a new shell slot `shell.header.end` (apps/web edit, flag) with `blocking` count (red) and unread
   count; opens a panel (Effect UI island `notification-panel`): tabs Needs you / All / Snoozed / Archived, filters
   kind + subject in the URL (`?inbox=needs-you&kind=runs.approval`), rows grouped by `groupKey` (collapsed with count),
   inline action buttons (primary first, `confirm` dialog, `fields` inline), swipe/kebab for read/snooze/archive.
   Phone (≤ 600 px): full-screen sheet, 44 px rows, actions in a bottom sheet. Two panel instances keep their own
   filters (rule 7, test). Thread-row badges keep reading `inbox.watch` (unchanged).
2. **TUI:** `/inbox` (and `ctrl+t`) lists with group headers; keys `enter` open subject, `a` action menu (numbers),
   `r` read/unread, `s` snooze (1h / tomorrow / until change), `e` archive, `f` cycle view. Status-bar badge stays.
3. **CLI:** all generated from exposures (`harness-exposures.ts`): `mao inbox [--view needs-you|all|snoozed|archived] [--kind]`,
   `mao inbox act <id> <action>`, `mao inbox read|unread|archive|snooze <id…>`, `mao inbox mute --kind`,
   `mao inbox prefs`. Delete the hand-written `apps/cli/src/commands/inbox.ts` once parity holds; keep
   `inbox-lines.ts` as the row renderer.
4. **MCP / agent tools:** the same exposures. `inbox.act` description: "Runs only when the user asked."

### 2.6 State and retention

1. State per participant on the row (read, archived, snoozed, resolved), synced by the existing bus topic + cursor:
   every client (web, TUI, phone) converges; snooze wake-up is a sweep each minute (`Schedule.spaced`) that publishes
   `Upserted` for rows whose `snoozedUntil` passed.
2. Retention (config `inbox.retention`, defaults): `info` read → 7 d; archived/resolved/expired → 30 d; any row → 180 d;
   cap 2 000 rows per participant (oldest closed first, never an open `blocking` row). Daily prune + on-startup prune,
   health entry on failure (pattern `plugins/runs/src/housekeeping.ts`). `notifications.prune { confirm: true }` runs it now.
3. Expiry: `expiresAt` passed → `resolvedAt`, `resolution: 'expired'`, actions disabled (portal links, access requests).

### 2.7 Kinds and writer migration (§6 chunk W*)

| Kind | Writer (file) | Severity | Audience | Actions | Dedupe / group |
| --- | --- | --- | --- | --- | --- |
| `runs.approval` | inbox `syncRun` → moves to runs (`plugins/runs`) | blocking | Caller + thread creator | approve/reject (`runs.approve/reject`), open | runId / thread |
| `runs.failed`, `runs.finished` | same | failed / info | same / creator if not watching | retry, open | runId |
| `threads.mention` | inbox `observeMessage` | blocking | mentioned | reply (open), open | messageId / thread |
| `web.access-request` | web-app (x-web-ask-access) | blocking | Owner | approve (confirm with match code), deny | requestId; expiresAt = request TTL |
| `invites.joined` | invites | ready | invite creator | open thread, revoke | invite:participant |
| `team.comment`, `team.steer` | team (`team.comment`, steering) | ready / blocking | Thread − author | reply, open | commentId / thread |
| `portals.expiring` | portals | ready | portal owner | extend, revoke | portalId; expiresAt = portal expiry |
| `health.finding` | observability health | failed | Owner | dismiss (`health.dismiss`), open | health key (fixes stacking) |
| `doctor.finding` | runtime doctor | failed/ready | Owner | run fix command (op), open | check id |
| `budgets.threshold`, `budgets.exceeded` | budgets | ready / failed | existing recipient rule → Audience | raise limit, pause runs | budget:key:window |
| `accounts.quota-reset` | ai-accounts | info | account owner | switch account / resume queued | account:window |
| `process.osc` | processes, shell, agent-runtimes (via `notifications.terminal`) | info | Caller | open process | none / source |
| `goals.stopped`, `reviews.requested`, `questions.asked`, `queue.landed`, `server-clients.new`, `mail.received` | goals, reviews, questions, integration-queue, server-clients, agent-mail | per writer | existing recipient | answer (choices → `questions.answer`), open, approve review | their ids |

## 3. Chunks

First wave (A, then B–E in parallel against A's contracts; files disjoint):

| Chunk | Exec | After | Files (only these) |
| --- | --- | --- | --- |
| A contracts + model | flash-1 | — | NEW `plugins/inbox/src/center/{contracts.ts,kind.ts,model.ts}`, `plugins/inbox/test/center-model.test.ts`; EDIT `plugins/inbox/src/index.ts` (append exports), `plugins/inbox/package.json` (`./center` export) |
| B store + core ops | flash-2 | A | `plugins/inbox/src/{store.ts,plugin.ts,contracts.ts}` (migration `003-notification-center`, publish/resolve/reconcile/list views/archive/snooze/mute, adapters for send/terminal/syncRun/mentions), `plugins/inbox/test/{center.test.ts (new),inbox.test.ts}` |
| C actions | flash-3 | A | NEW `plugins/inbox/src/center/act.ts` (`inbox.act` plugin `notification-actions`, own `definePlugin` in the inbox package like `web-push`), `plugins/inbox/test/act.test.ts`; EDIT `packages/runtime/src/builtins.ts` (inbox entry: add the plugin, 1 line) |
| D preferences + quiet hours + channels | flash-4 | A | NEW `plugins/inbox/src/center/{preferences.ts,quiet-hours.ts}`, `plugins/inbox/test/{preferences.test.ts,quiet-hours.test.ts}`; EDIT `plugins/inbox/src/categories.ts` (match kind ids), `plugins/inbox/src/desktop-notifications.ts`, `plugins/inbox/src/web-push/plugin.ts` (read `channels`/`urgent` from the new deliver input) |
| E audience | flash-5 | A | NEW `plugins/members/src/notification-audience.ts`, `plugins/team/src/notification-audience.ts`, tests beside them; EDIT `plugins/members/src/plugin.ts`, `plugins/team/src/plugin.ts` (one `around` contribution each) |

Later (each disjoint; start after B lands):

| Chunk | Files |
| --- | --- |
| F exposures (CLI + MCP) | `plugins/mcp/src/harness-exposures.ts` (inbox/notifications block only), `apps/cli/src/commands/inbox.ts` (delete), `apps/cli/src/registry.ts`, `apps/cli/src/inbox-lines.ts`, `apps/cli/test/inbox-line.test.ts`, `apps/cli/artifacts/inbox-session.txt` (new) |
| G web bell + panel | `apps/web/src/web/views/notifications/{bell,panel,row,filters}.ts` (new), `apps/web/src/web/plugin-ui.ts` (slot `shell.header.end`), `apps/web/test/notifications-panel.system.test.ts` (new, desktop + 390 px screenshots, two-instance test) |
| H TUI | `apps/tui/src/app/{commands,update,view,slash,model}.ts`, `apps/tui/test/inbox.test.ts` |
| I terminal channel + push delay | `plugins/inbox/src/center/terminal-channel.ts` (new), `apps/cli/src/repl-loop.ts` (ring on `Upserted` with `ring`), `plugins/inbox/src/web-push/plugin.ts` |
| J retention | `plugins/inbox/src/center/retention.ts` (new), test, `packages/runtime/src/builtins.ts` (`InboxConfig.retention`), `plugins/config/src/registry.ts` (`inbox.retention`, `inbox.preferences` lines) |
| W1 runs + mentions kinds | `plugins/runs/src/notification-kinds.ts` (new), move `syncRun` out of `plugins/inbox/src/plugin.ts` |
| W2 health + doctor | `plugins/observability/src/health-plugin.ts`, `packages/runtime/src/doctor-plugin.ts` |
| W3 budgets + quota | `plugins/budgets/src/engine.ts`, `plugins/ai-accounts/src/plugin.ts` |
| W4 web-app access requests | `plugins/web-app/src/plugin.ts` (**after** x-web-ask-access lands) |
| W5 invites + team + portals | `plugins/invites/src/plugin.ts`, `plugins/team/src/plugin.ts`, `plugins/portals/src/plugin.ts` |
| W6 goals, reviews, questions, queue, server-clients, agent-mail | their `plugin.ts`; questions drops the mirrored row in favour of kind `questions.asked` with `choices` actions (keeps `inbox_questions` as its own state) |
| W7 OSC | none in writers: `notifications.terminal` adapter (B) already maps to `process.osc` |

## 4. Chunk steps (first wave)

A1. Failing test first `center-model.test.ts` (pure, `@effect/vitest`, no kernel), ported cases from dshfiles
    `attention-model.test.ts`: publish new → open unread; same fingerprint → occurrences 2, no delivery flag; changed
    fingerprint after archive → reopened unread; snooze-until-change lifted by change, not by same; resolve → closed,
    reopened only by a changed publish; expiry → resolved `expired`; `pruneIds` honours §2.6 (never an open blocking row);
    view filters needs-you/snoozed/archived. Before: module missing → fail.
A2. `contracts.ts` (§2.1 schemas + op definitions of §2.2 incl. errors `NotificationClosed`, `ActionNotAllowed`,
    `UnknownAction`), `kind.ts` (`defineNotificationKind`, `action`, `notify`, `resolveNotification`; `notify` checks
    `kernel.operation('notifications.publish')` like `integration-queue/src/plugin.ts:212`), `model.ts` (transitions).
    Typecheck test: `action(runsApprove, { wrong: 1 }, …)` fails to compile (`// @ts-expect-error`).
B1. Failing tests `center.test.ts` (kernel with threads, runs, inbox): publish with dedupe twice → one row,
    occurrences 2, one `notifications.deliver`; `inbox.archive` then changed publish → reopened; `inbox.snooze
    {untilChange}`; `notifications.resolve` resolves every recipient's row; `notifications.send` still returns a row
    (kind `inbox.message`); `inbox.list {view:'needs-you'}` order; alice cannot archive bob's id (`InboxItemNotFound`).
B2. Migration `003-notification-center`: add columns `kind_id, payload, severity, subject, actions, group_key,
    fingerprint, occurrences, archived_at, snoozed_until, snooze_until_change, resolved_at, resolution, expires_at,
    opened_at`; backfill from legacy `kind` (`needsApproval→runs.approval/blocking`, `failed→runs.failed/failed`,
    `mentioned→threads.mention/blocking`, `finished→runs.finished/info`, `notification→inbox.message|process.osc/ready`);
    change `dedupe_key` uniqueness to `(participant_id, kind_id, dedupe_key)`; indexes `(participant_id, archived_at,
    resolved_at, severity, created_at DESC)`, `(participant_id, group_key)`, `(expires_at)`, `(snoozed_until)`.
B3. `AttentionItem` stays the wire shape of `inbox.list/watch` for one release with the new fields optional-added;
    web thread-list and TUI compile unchanged (check `pnpm exec tsc -p apps/web` path via `node --run typecheck`).
C1. Failing `act.test.ts`: approve a `runs.approval` row → run resumes, row resolved "Approve by alice" for both
    recipients; bob (not a recipient) → `InboxItemNotFound`; caller with `CallerGrant` lacking `runs.approve` →
    `ActionNotAllowed`, run untouched; members policy denying → the policy error surfaces, row unchanged; resolved row →
    `NotificationClosed`; unknown action id → `UnknownAction` with the row's action ids in the hint.
D1. Failing tests: participant pref disables `push` for `budgets.*` → deliver input lacks `push`; quiet hours 22:00–07:00
    Europe/Paris at 23:30 (`TestClock`) → `ready` row gets `inApp` only, `blocking` row keeps desktop+push; legacy
    `inbox.categories` with `kinds: ['failed']` still routes `runs.failed`; preferences change publishes on the bus.
E1. Failing tests: `Owner` with members off → `local`/runtime owner; with members on → installation owners;
    `Team {role:'admin'}` → team admins; `Thread` → creator + posters + share grantees minus `except`.

## 5. Do not touch

1. `plugins/web-app/**` until x-web-ask-access lands (W4 after).
2. `apps/web/src/**` except chunk G's files (flag the new slot to lead).
3. `docs/reference/**`, `packages/sdk/src/generated/**` (lead regenerates once).
4. `builtins.ts` outside the inbox entry / `InboxConfig`; `registry.ts` outside the inbox lines.

## 6. Done criteria (lead, per wave)

1. `pnpm exec vitest run plugins/inbox plugins/members plugins/team packages/runtime/test/builtins.test.ts` → pass.
2. `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run lint:cycles` (no inbox ↔ runs cycle
   once W1 moves run kinds into runs) → clean.
3. `node --run audit -- plugins/inbox` → no new finding; `node --run obvious:check` after F.
4. G: `pnpm exec vitest run apps/web/test/notifications-panel.system.test.ts`, screenshots desktop + 390 px with
   `MAOCODE_SCREENSHOTS=1`. F: recorded CLI session artifact.

## 7. Traps

1. Nested `invoke` inherits `CurrentInvocation` and `CallerGrant` but **does not** re-check the exposure: `inbox.act`
   must check `CallerGrant` itself (§2.3 step 3).
2. Rendering happens in the writer: never import a writer from the inbox (cycle `@maocode/inbox` → `@maocode/runs`
   already exists, `leftovers/src/plugin.ts:39`). Kinds live in the writer package and import `@maocode/inbox/contracts` only.
3. `dedupe_key` UNIQUE today is global: the migration must rebuild it (SQLite: new table + copy, in one transaction).
4. Observe taps are detached: tests wait on a Deferred/queue, never `sleep`. Snooze wake-up and push delay use `TestClock`.
5. Payload is `Schema.Unknown` on the wire; never spread it into outputs or logs (rule 10); spans carry kind/ids only.
6. `notifications.send` and `notifications.terminal` keep their inputs (agents and tests call them).
7. Default test timeout 2 s; `node --run`, arguments after `--`.

## 8. Authz summary

1. Every `inbox.*` read/mutation acts on the caller's own rows; another's id = not found (no probing).
2. `notifications.publish/resolve/reconcile/audience/deliver` are Internal (no exposure group).
3. `inbox.act` = the target op's own authorization + exposure grant; the center grants nothing.
4. `notifications.prune` = `@admin`, `confirm: true`. Preferences: own participant only.

## 9. Open questions (defaults used when unanswered)

1. Severity scale: dshfiles 4 levels `blocking/failed/ready/info` (default) or macOS-style interruption levels?
2. Row = one per recipient (default; per-participant state is trivial) vs one shared row + per-participant state table.
3. New web slot `shell.header.end` for the bell (default) or `statusbar.items` (exists, no apps/web change, weaker on phone)?
4. Should run approval rows move into `plugins/runs` (W1, default yes) or stay derived inside the inbox?
5. Email / Slack channels: deferred (needs transport + secret); confirm.
6. Retention defaults (7 d / 30 d / 180 d / 2 000 per participant) OK?
7. Item lifecycle as a pure transition module (default, like dshfiles) or an XState v6 machine (architecture rule 8)?

## Lead decisions

- (user, 2026-11-27) Runs anywhere (golden rule 6): the core of this feature must run on Cloudflare Workers / Durable Objects. No direct filesystem or process dependency. Storage, blobs, delivery and scheduling go through the existing pluggable contracts (effect/sql, the artifact store, the relay), and any CLI or OS integration (Taildrop, desktop notifications, keychains) is an optional adapter plugin, never a requirement of the core.
