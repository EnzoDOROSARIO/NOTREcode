# One sync engine for anything with a local and a remote state

Owner ask (2026-12-07): "we need a lightweight sync engine (existing or custom, as long as it's fast, resource
efficient, robust and correct) so that whenever we do stuff locally it also syncs to the backends (Linear or others),
ideally both directions — and not just for this feature but for anything with a local and a remote state."

Fixed by the owner before this research (workstream backends WH28/B1–B9): Linear first; the sync state lives in the
workstream plugin's SQLite; a failed sync warns and never blocks the local work; a tracker edit arrives as a revision
for review, never an overwrite; a 60 s debounce; tokens are `secret:ALIAS` references.

Method: the need was rephrased neutrally and asked to three fresh models (ask-rephrased): GPT Sol (`codex exec`,
gpt-6.2-sol), Mistral Vibe (`vibe -p`) and DeepSeek 4.1 Flash (`flash-seat.sh`, opencode-go-mathias). Round 2 showed
the default below. Answers are kept verbatim after the evidence. Then the recommendation, the slices and what this
changes in [workstream-backends.md](../../plans/work/workstream-backends.md).

## 1. The owner's own sync engine: starboard

Source: `~/dev/starboard` (Cloudflare Worker + D1, Vite/React client). Its sync engine is one 160-line function plus a
checkpoint table, not a framework — worth reading because it is the shape the owner already ships.

1. `apps/starboard-api/src/sync.ts:82` `syncProvider`: gets the provider row, refuses a disconnected one, then does one
   cheap check first — a _snapshot_ comparison (`starCount`, `latestStarredAt`) to answer "Already up to date" without
   paging (`snapshotsMatch`, `:46`). Without a snapshot, it trusts a sync younger than a day (`:106`).
2. Cursor: one JSON checkpoint per (account, provider): `{next, complete, seenExternalIds}` (`:13`, `:33`), stored in
   `sync_checkpoints` (`repository.ts:482`), so a reload resumes a partial import and a completed import does not
   restart (`sync-resume.spec.ts`).
3. Pull loop: at most 5 pages per call (`maxPages = 5`), each page upserted by `externalId`, each seen id recorded; if
   a provider says `hasMore` without a cursor it is an error, never an infinite loop (`:140`).
4. Deletion: only after a _complete_ pass does `removeEntriesNotSeen` delete rows the provider no longer reports
   (`:146`, `repository.ts:474`). A partial pass never deletes.
5. Failure: typed `SyncServiceError` with a status; the scheduled handler syncs every connected provider every run
   (`index.ts:594`). Automations fire per added entry and once per completed sync.
6. The client takes a different shortcut: the workspace is fetched over REST, entry edits are `PATCH`es; the README's
   "offline mutation outbox" has no implementation in the tree (searched: no outbox/IndexedDB write queue in
   `apps/starboard/src`), so do not cite it as a working example.

What to take: the resumable per-provider checkpoint written in the same place as the rows it describes, the cheap
"already current" check before paging, the complete-pass-only deletion rule, 5-page work slices, and the typed failure.
What to skip: page-number cursors and full re-imports; a foreign tracker (Linear) has `updatedAt`/cursor semantics and
rate limits the snapshot shortcut does not model.

## 2. What notrecode already has (one concern, one system)

The repository already contains a two-way tracker sync, a provider port to learn from, and the durability seams an
engine needs. Building a second loop beside them would break golden rule 15.

1. **`plugins/backlog/src/sync.ts` (406 lines)** is a working two-way sync: pushes what changed locally since
   `external.syncedAt` (`:82`), pulls the tracker's issues (`:119`), imports new ones, mirrors comments by
   `externalId`, flags a status disagreement as `attention: 'tracker'` instead of moving the item (`:93`, `:190`),
   turns a vanished issue into a `missing` attention row (`:183`), writes `recordSync(source, at, error)` and returns a
   typed report even on failure (`:203–215`). Its own comment names the origin: "Symphony SY2/SY3, dshfiles' sync
   engine reduced to what a board needs". Field ownership is real: the tracker owns the issue text, the board owns
   status, and a disagreement is a person's call.
2. **`~/dev/dshfiles/plugins/@dshfiles/backlog/src/provider-port.ts`** is the generic backend port the backlog sync
   was reduced from: a descriptor with capabilities (`read`, `write`, `create`, `delete: close|archive|delete`,
   `statusModel`, `bodyFormat`, `comments`, `labels`, `priority`, `parent`, `relations`, `changeFeed: since-cursor |
   etag-poll | full-scan`, `rateLimit`), and methods `pull` (one page + `nextPage` token + `checkpoint`, `complete`),
   `push(key, patch)`, `create(patch)`, `comment`, `archive`, `fetch`, `resolve`, `identity`. Notion's adapter
   (`backlog-notion/src/notion-provider.ts:326`) shows a `since-cursor` feed using `last_edited_time` with a page
   token and a checkpoint returned only on the last page. This is the part to adapt, not to re-invent.
3. **`plugins/workstream` B1–B9** already plans the workstream side: a `WorkBackend` seam, `Projection`, `RemoteState`,
   repo→tracker projection, a `workstream_sync` SQLite table, a Linear plugin, tracker→repo intake batched per debounce
   window, a run from main after landing, then GitHub Issues ([the plan](../../plans/work/workstream-backends.md)).
   If this engine lands, B1's `WorkBackend` _is_ its adapter port rather than a second seam.
4. **SQLite per plugin**: every store migrates its own tables (`migrate({plugin, migrations})`, e.g.
   `plugins/backlog/src/store.ts:16`), so sync state in the workstream plugin's SQLite is the existing pattern, not a
   new one.
5. **Durable timers**: `plugins/triggers/src/sources/time.ts` already runs durable `after | at | every` timers and cron
   with a cursor, survives restarts and is what `notre serve` hosts. A 60 s debounce is a trigger (or a `next_at` column
   plus the existing scheduler), not a new daemon.
6. **Effect 4.1** ships `effect/workflow` with `Workflow`, `Activity`, `DurableClock`, `DurableDeferred` and
   `DurableQueue` (`~/.references/effect-4.1.0/packages/effect/src/workflow`). notrecode imports none of it today
   (`grep -r effect/workflow` → 0), so adopting it for retry/backoff is a first use that needs its own proof; a
   storage-backed `next_at` lease is the smaller first step and works on a DO and a laptop alike.
7. **Other local+remote states the owner named, checked honestly**: the backlog↔tracker loop (built) and the
   workstream↔tracker loop (planned) are the only two-way states today. Config profiles are local files (an
   export/import is a one-shot transfer, not sync); memory is local SQLite with no remote; chat-bridge already plans a
   durable delivery outbox in its DO but the DO owns it (same pattern, different authority); fleet hosts are a
   coordinator-side roster (workers hold no copy); the tunnel's public URL is transient web-auth state. So: a generic
   engine now has two real consumers, not six — enough to be generic, not enough to justify a capability matrix per
   backend.

Prior in-repo decision this research agrees with: Linear's own model is per-field LWW with a CRDT only for issue
description text, and every field change is listed in the activity log
([multiplayer.md](../../plans/work/multiplayer.md), [Linear sync engine notes](https://www.fujimon.com/blog/linear-sync-engine)).
Field ownership plus a review path is the notrecode version of that: LWW is too lossy for a status someone must see.

## 3. Reference engines

| Engine                                                                                                                                  | Model                                                                                                                                                                                                                               | Conflict rule                                                                                          | Footprint                                                             | Fit for notrecode                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Linear's sync engine](https://www.fujimon.com/blog/linear-sync-engine) ([talk](https://linear.app/now/scaling-the-linear-sync-engine)) | Server-authoritative object graph; the client mutates an in-memory graph, a transaction queue persisted in IndexedDB pushes to the server, edits apply locally first, deltas arrive over a socket and update the graph + IndexedDB. | LWW per field; CRDTs only for issue descriptions (2024 talk).                                          | Client runtime + server service; not a library.                       | **Adapt, not adopt.** Take the persisted mutation queue + optimistic local apply + server-calculated result. It syncs _Linear's own_ backend; notrecode syncs a foreign tracker with field ownership and review.                                                            |
| [Replicache](https://doc.replicache.dev/concepts/how-it-works)                                                                          | Client key-value view with mutators; push endpoint re-runs mutations server-side, pull returns a cookie + patch + `lastMutationIDChanges`; the client rewinds, applies the patch and rebases pending mutations.                     | Application-defined inside mutators; server result wins; exactly-once by mutation id ≤ lastMutationID. | In-browser JS + your push/pull endpoints; needs a server you own.     | **Reject as the engine.** Its rebase machinery assumes the remote is a key-value store you control; a tracker exposes issues, comments and workflow states, not a rebased keyspace. Take the idempotency discipline (`clientID:seq` + a server watermark) for the outbox. |
| [Zero](https://zero.rocicorp.dev/)                                                                                                      | `zero-cache` keeps a read-only Postgres replica, watches the WAL and serves query-driven deltas to IndexedDB clients; writes go through mutators to your server.                                                                    | Server-authoritative; LWW-ish per row.                                                                 | A cloud service + Postgres + client SDK.                              | **Reject.** Requires owning Postgres and running zero-cache; notrecode's local state is per-installation SQLite and the remote is SaaS.                                                                                                                                     |
| [ElectricSQL (Postgres Sync)](https://electric.ax/sync/postgres-sync)                                                                   | Elixir service between your API and Postgres; logical replication into Shapes (SQL query subsets) streamed over HTTP/CDN to clients.                                                                                                | Read path only; "writes go through your existing backend".                                             | One service + Postgres.                                               | **Reject.** Read-path only, and the authority is Postgres. Its shape/shape-log idea is what a pull cursor already does at this scale.                                                                                                                                     |
| [PowerSync](https://docs.powersync.com/handling-writes/write-path/overview)                                                             | Local SQLite replica driven by sync rules over Postgres/MySQL/MongoDB/SQL Server; local writes are queued and uploaded to your backend API, retried with backoff.                                                                   | Server-authoritative; local write queue, last-write-wins unless the backend says otherwise.            | Hosted or self-hosted sync service + client SDKs + a source database. | **Adapt the mechanics, not the product.** The upload queue + batch + backoff is the closest existing shape to what notrecode needs; there is no source database to replicate from.                                                                                          |
| [LiveStore](https://docs.livestore.dev/overview/how-livestore-works/)                                                                   | Event sourcing: events sync across clients through a sync backend and materialize into a local reactive SQLite database; Cloudflare DO adapter; Effect 4 schemas in 0.5.                                                            | Deterministic materialization from an ordered event log; conflicts at the event/intent level.          | Client + sync backend + DO adapter; a new state model.                | **Not now.** It would mean moving domain state into events; the gain is replay, which the tracker sync does not need. Watch it for the web client's own state, not for Linear.                                                                                            |
| [Automerge](https://github.com/automerge/automerge) / [Yjs](https://github.com/yjs/yjs)                                                 | JSON CRDT / text CRDT with a sync protocol; peers converge regardless of order.                                                                                                                                                     | Automatic, deterministic merge.                                                                        | Library, small; Yjs providers per transport.                          | **Text only.** Good for a shared description/space body (spaces already use Yjs deltas, VISION 5.24); wrong for status, assignee or a comment side effect, where a merge is not a decision.                                                                               |
| [TinyBase](https://tinybase.org/guides/synchronization/using-a-mergeablestore/)                                                         | JS store; `MergeableStore` is a LWW CRDT with metadata per cell; persisters move it between stores.                                                                                                                                 | LWW per cell.                                                                                          | Tiny JS library.                                                      | **Reject.** A second store model with LWW only and no field ownership; it would duplicate the SQLite authority.                                                                                                                                                           |
| [Triplit](https://github.com/aspen-cloud/triplit)                                                                                       | Full-stack syncing database: client + server schema, websockets, pluggable storage including Durable Objects.                                                                                                                       | Server-authoritative with per-triple sync.                                                             | Server + client SDKs + a schema; a database, not an engine.           | **Reject.** It replaces the storage model; notrecode's remote is a foreign API, and the local authority is plugin SQLite.                                                                                                                                                   |
| `effect/workflow` (pinned 4.1)                                                                                                          | Durable execution primitives: `Workflow`, `Activity`, `DurableClock`, `DurableDeferred`, `DurableQueue`.                                                                                                                            | None (not a conflict model).                                                                           | Already in the pinned dependency; unused today.                       | **Use later, narrowly.** A durable queue/clock is the right home for retry/backoff and the 60 s debounce once the storage-backed `next_at` lease proves insufficient; first use needs a test.                                                                             |

Also read and rejected as whole answers: CouchDB/PouchDB replication (rev trees + `_changes` are a good protocol but a
document store, and its conflict model keeps both revisions where notrecode wants one reviewable proposal), WatermelonDB
sync (single opaque watermark + three-bucket push is the smallest good protocol; its server always wins), and
Nango/Merge-style connector SaaS (solves OAuth/pagination/rate limits but not field ownership, review or local-first
work).

## 4. Round 1, verbatim (neutral need, no notrecode version shown)

### GPT Sol (codex exec, gpt-6.2-sol)

```
OUGABOUGA

## SHOWCASE

1. **Closest products.** **PowerSync** is closest for server-authoritative push/pull with local SQLite. **Automerge** handles offline peer edits that should converge through CRDTs. **LiveStore** projects an event log into SQLite. **Exalate** handles cross-SaaS issue mapping. The full workflow fits a transactional SQLite outbox/inbox with an explicit review step.

2. **What to copy and skip.**

   | Product | Copy | Skip |
   |---|---|---|
   | PowerSync | Durable local upload queue and checkpointed downloads | A dedicated replication service for this bridge |
   | Automerge | Stable change IDs for deduplication | Automatic merging of fields with explicit owners |
   | LiveStore | Replayable intent records and deterministic state updates | Whole-app event sourcing and external writes triggered by replay |
   | Exalate | Per-connection mappings, directional field rules, and filters | The managed sync runtime and automatic application of inbound edits |

3. **Build in this order.**

   1. **Model.** In one SQLite transaction, check the expected local revision, save the edit, and enqueue its outbound intent. Keep external ID mappings, the last agreed snapshot, and pending inbound changes per connection. Local saves finish at SQLite commit.
   2. **Pull.** Commit each page’s deduplicated inbox entries and next cursor together. Prefer change tokens. For timestamp polling, overlap windows and dedupe by record and version. Periodically reconcile to catch missed records and deletions. Snapshot-only APIs can miss intermediate edits.
   3. **Push.** Send creates before dependent updates and comments. Give each operation a stable key and freeze its payload on first send. Retry an ambiguous create or comment only while the provider enforces idempotency or a unique client-chosen ID. Otherwise park it for reconciliation. Save the returned ID and acknowledge only the queued revision, so newer edits stay queued.
   4. **Review.** Stage external changes and deletions for approval. Suppress only confirmed echoes of your own writes. Push patches limited to local-owned fields. Use the last agreed snapshot to detect same-field drift, use conditional writes where supported, and recheck versions when the person approves.
   5. **Operate and test.** Back off with jitter, honor `Retry-After`, and surface permanent errors. Track queue age, pull lag, and unresolved writes by connection. Test with real SQLite and provider sandboxes. Drop a successful create or comment response, crash before saving the cursor, replay a page, and edit locally while a push is in flight.

4. **Build it.** Roughly 1–2k lines is plausible for the core. Budget adapters, review UI, and tests separately. Run the same bounded sync batches from a laptop timer or an edge trigger backed by durable SQLite. Give each connection one dispatch owner if both runtimes are active. A custom engine can miss pages or strand jobs through bad cursor or lease logic. Adopting an engine adds a service, state model, or vendor dependency. Its replay and merge paths still need to respect the approval gate and the SaaS endpoint’s write guarantees.

5. **Put the receipt on the remote record.** Where supported, include the operation ID in remote metadata as part of the create or comment, so a crash-after-create is reconciled by a read instead of a guess.

**Score: 9/10.** Strongest reason for: a local edit, its durable intent and its dedupe key commit in one SQLite transaction, so no local write is lost and retries are safe.
```

### Mistral Vibe (vibe -p)

```
Read as: two-way sync between local SQLite and N heterogeneous SaaS APIs, with field ownership, human review, offline tolerance, and exactly-once on create/comment. No engine does all of that; several do the halves well.

## 1. Closest existing engines

| Engine | Approach | Why it's close | Where it stops |
|---|---|---|---|
| **CouchDB replication** (+ PouchDB) | Server-authoritative-ish bidirectional, rev trees | The published algorithm for *never silently overwrite*: `_rev` optimistic concurrency, non-winning revisions retained and surfaced as conflicts, `_changes?since=` resumable watermarks, replicator is crash-safe and re-runnable | HTTP/doc-store protocol, MapReduce, no field ownership, assumes Couch at one end |
| **WatermelonDB sync** | Pull-changes-since-cursor + push created/updated/deleted | The smallest explicit bidirectional protocol in production: one opaque `lastPulledAt` watermark, three-bucket push, server returns per-record rejections | Server always wins by default; tied to RN record model; no notion of field owners |
| **Replicache / Zero** | Client mutation log, optimistic apply + rebase, server-authoritative | Nails idempotency: mutation IDs `${clientID}:${seq}` with server-side `lastMutationID` per client; no lost local writes; cookie-based consistency | Assumes you own the server and its KV/Postgres; LWW-ish resolution; heavy rebase machinery |
| **PowerSync** | SQLite replica + local write queue | The only mature SQLite-native **upload queue**: local writes land in a CRUD table, batched, retried with backoff, never block the UI | Postgres-centric sync rules, hosted service, one backend assumed |
| **Nango / Merge.dev** (connector axis) | Unified connector layer | Exactly your "one per team, different pagination/rate limits/capabilities" problem: cursor normalization, per-provider throttling, OAuth | Their normalized schema fights your field ownership; pricing |

Approaches compared: **server-authoritative push/pull** (Zero, PowerSync, Electric, Linear) is the right shape when you own the server — you don't, you own N foreign servers. **CRDTs** (Yjs, Automerge, Loro, Ditto) are wrong: issue-tracker fields are not commutative, and a CRDT will happily merge a status change you wanted a human to see. **Event-sourced local DB** (Fireproof, Datomic-lite) buys replay for free but adds schema churn. **Enterprise sync platforms** (MuleSoft, Boomi, Workato, Unito, Hightouch/Census) solve field mapping and reverse-ETL but not review, offline, or exactly-once creation.

## 2. Copy / skip

- **CouchDB** — copy: rev-tree check-and-swap, keep-both-and-flag conflicts, `since`-token checkpointing committed with the data it produced, replicator restartability. Skip: HTTP protocol, doc JSON store, views, clustering, attachment handling.
- **WatermelonDB** — copy: single opaque per-stream watermark, three-bucket push, server returning explicit per-record rejections instead of silently winning. Skip: RN/decorator model, its `_status/_changed` columns, default server-wins.
- **Replicache/Zero** — copy: mutation ID as the durable idempotency key written in the same transaction as the user's edit; per-client `lastMutationID` dedupe on apply. Skip: rebase, poke/pull websocket loop, their query engine, licensing.
- **PowerSync** — copy: outbox row per op, batched send, exponential backoff with jitter, inflight lease + visibility timeout so a crashed worker's rows get reclaimed, writes never blocked by network. Skip: Postgres authority, sync-rules DSL, hosted runtime, vendor lock.
- **Nango/Merge** — copy: capability matrix per provider, opaque cursor per stream, persisted token-bucket per connector, webhook-wakes-you-but-carry-no-truth. Skip: their normalized object model, seat pricing, OAuth-only assumptions.

## 3. The usual way to make this good

1. **Data model.** `entity(local_id, connector_id, remote_id, remote_version, updated_at, base_snapshot_json)`; `sync_link(local_id, connector_id, remote_type, remote_id, etag)`; `outbox(idempotency_key UNIQUE, connector_id, entity_id, op, payload_hash, state, attempts, next_at, last_error, remote_result)`; `inbox(connector_id, remote_event_id UNIQUE, payload, applied_at)`; `audit(...)` doubling as the review queue. Field ownership lives in a per-connector manifest (`owner: local | remote | review`), never in `if` branches.
2. **Keep a base snapshot.** Last-synced copy per entity. Without it you cannot distinguish "remote changed this field" from "local changed this field" — every merge becomes a guess. This is the most-skipped step and the one that makes review-without-overwrite possible.
3. **Cursors.** Opaque per connector+stream, stored in the DB, written **in the same transaction** as the rows it produced. Add a trailing re-poll window (`since - skew`) because provider clocks lie, and dedupe by remote event ID regardless of cursor.
4. **Idempotency.** Key generated at intent time, committed with the user's edit, `UNIQUE` in outbox. Send as `Idempotency-Key` where supported; where not, create-if-absent by searching an addressable marker first and persisting `remote_id` immediately. Inbox dedupes on `UNIQUE(connector_id, remote_event_id)`. State plainly: exactly-once = at-least-once delivery + dedupe at both ends.
5. **Conflict rules.** Field-level, three-way, ownership-gated. Remote changed a remote-owned field → apply quietly. Both touched a local-owned field → write neither side, keep both, enqueue a review item with a per-field diff. Tombstone deletes; delete-plus-remote-edit → resurrect and flag. One writer per connector (lease + fence).
6. **Retries.** Lease/visibility timeout in the DB, exponential backoff with jitter, per-connector token bucket, circuit breaker, dead-letter/quarantine, per-entity ordering.
7. **Observability.** Queue age, pull lag, unresolved writes, retry counts, rate-limit waits, conflict count, audit trail.
8. **Tests.** Crash between remote success and local commit, duplicate/out-of-order pages, 429/500/timeout, local edit during an in-flight push, replay of a page, paginated pull interrupted.
```

_(Vibe's headless output was cut off after step 8 in the seat's answer; the rest did not arrive.)_

### DeepSeek 4.1 Flash (flash-seat.sh)

```
1. **No single product solves exactly this.** The closest fit is a composite: **Replicache/Zero** (or PowerSync/ElectricSQL) for server-authoritative local-first push/pull sync with a client mutation log; **Nango** (or Merge/Tray) for SaaS connector/auth/pagination/rate-limit/webhook plumbing; **Temporal/Inngest** or a plain transactional outbox for durable retries/idempotency; and **CouchDB/PouchDB** or **Automerge/Yjs** only for revision/conflict/CRDT patterns.
   Main approaches: server-authoritative push/pull is the best default for structured fields; CRDT is good for concurrent document text but poor for side-effecting issue/comment creation and field ownership; event-sourced local DB gives audit/replay but is heavier; transactional outbox/inbox is the correctness foundation; enterprise sync platforms solve connectors, not offline/local-first conflict review.

2. **What to copy / skip:**
   - **Replicache/Zero:** copy client IDs, mutation IDs, version cookies, push/pull protocol, optimistic rebase/rollback. Skip assumptions that the external SaaS is your app backend.
   - **PowerSync/ElectricSQL:** copy SQLite sync rules, upload queue, read-path/watermark ideas. Skip if they force Postgres/hosted service or don’t model external SaaS writes.
   - **Nango/Merge/Tray:** copy connector abstraction, OAuth, pagination, rate-limit backoff, webhook dedupe, raw payload preservation. Skip lossy “unified schemas” and hosted token storage unless acceptable.
   - **Temporal/Inngest:** copy durable activities, retries, timers, idempotency. Skip the heavy cluster for a small team unless needed.
   - **CouchDB/PouchDB:** copy `_changes` cursor/checkpointing, revisions, tombstones, conflict records. Skip multi-master silent merge for fields with explicit ownership.
   - **Automerge/Yjs:** copy CRDT merge only for rich document bodies. Skip for status/assignee/issue fields and non-idempotent API writes.
   - **Plain outbox/inbox:** copy the transactionally coupled edit + outbox row and inbox event dedupe. Skip any “exactly once over HTTP” assumption; use at-least-once + idempotent reconciliation.

3. **Step by step:**
   - **Data model:** local entity UUID; external ID mapping; remote version/etag; per-connector/team/object/field ownership table; `outbox` for local intents; `inbox`/`remote_events` with unique external event IDs; `sync_state` cursors/watermarks; `conflicts`/pending-review patches; audit log; tombstones.
   - **Cursors/watermarks:** per connection+object cursor/watermark; advance only inside the same transaction that applies remote changes. Use overlap windows and periodic full reconciliation; don’t trust opaque cursors blindly.
   - **Idempotency keys:** client-generated mutation UUID for every outbox item; provider idempotency header if available; for issue/comment creation put a hidden correlation marker in the body/custom field and reconcile by searching it after crash/retry; conditional updates via etag/version; unique inbox event IDs.
   - **Conflict rules:** local-owned fields are never silently overwritten by remote; remote-owned fields reject/warn on local edit; shared fields use three-way base merge or become reviewable conflict patches. On 409, fetch remote and queue review. Deletes use tombstones.
   - **Retries:** DB leases/visibility timeouts, exponential backoff + jitter, per-connector rate limiter/token bucket, circuit breaker, dead-letter/quarantine, per-entity ordering. Serverless: use DB leases and cron/queue invocations, not process memory.
   - **Observability:** outbox lag, retry count, dead letters, inbox lag, cursor age, conflict count, API error/rate-limit waits; correlation/mutation IDs; audit trail.
   - **Testing:** fake SaaS APIs for 429/500/timeouts, pagination changes, duplicate/out-of-order webhooks; crash injection between remote success and local commit; property tests for outbox/inbox idempotency; connector contract tests; multi-worker concurrency tests.

4. **Write a small purpose-built outbox/inbox + conflict engine**, borrowing Replicache’s mutation-log discipline and Nango’s connector-adapter boundaries. Existing engines solve adjacent sync problems but still leave the hard parts: external API side effects, field ownership, reviewable conflicts, and crash-safe reconciliation.
   Failure modes: adopting an engine risks impedance mismatch, hidden merge semantics, lock-in, and still needing custom SaaS adapters; writing your own risks duplicating edge cases, connector maintenance, serverless lease bugs, and duplicate creation when an API lacks idempotency. Mitigate with correlation markers/read-back reconciliation and per-connector fault tests.

5. **Idea we might not think of:** treat non-idempotent external writes as *reconcilable events* rather than one-shot API calls. Put a client-generated correlation marker in every created issue/comment/custom field, then run a periodic “sync doctor” that searches/read-backs by marker, detects duplicates/orphans after crashes, and repairs or quarantines them. This turns weak external APIs into something closer to idempotent by reconciliation.

**Score: 9/10.** Strongest reason for: the local edit, durable intent, and dedupe key live in one SQLite transaction, so no local write is lost and retries/crashes can be made safe.
```

## 5. Round 2, verbatim (default shown, quoted in the prompt)

### GPT Sol (codex exec, gpt-6.2-sol)

```
OUGABOUGA

**SHOWCASE**

1. ⚠ **Keep the engine. Fix the merge base and checkpoints.** Store the last resolved value per field so three-way merge can recover it. Leave that base in place while review is pending. Commit page effects and the resume token together per binding and stream. Advance the watermark after the window drains. Refetch timestamp ties when there’s no provider revision. Tombstone from explicit deletes or an authoritative inventory. Round 1 is unavailable here. My cuts today are platform adoption, CRDTs for status, and feed modes Linear doesn’t use.

2. ⚠ **Two parts I’d shrink.**
   1. **Per-field dispatch.** Keep ownership per field. Enqueue one intent per logical remote mutation in the local edit transaction so fields that must change together travel together. Serialize by entity and hold comments until creation is confirmed.
   2. **Marker doctor.** Persist `sending` before HTTP. An ambiguous outcome becomes `uncertain` and pauses dependent intents. A positive marker lookup can resolve it. A missing marker leaves the outcome open. Replay only with provider idempotency or proof the attempt had no effect. Otherwise, reconcile by hand.

3. ⚠ **The hard limits are split authority and last-write-wins.** Give each binding one authoritative SQLite store. If the DO owns it, Node calls the DO. Keep transactions short and put HTTP outside them. Use the single replayable alarm for the earliest due work, with a recovery tick for the commit-to-alarm gap. An expired lease can’t fence a SaaS request already in flight. A preflight read still races with another writer. Sparse patches limit collateral damage. Preventing lost updates requires a provider-enforced version check or exclusive write authority over every field the request can overwrite.

4. **8/10.** I’d ship Linear first, with uncertain sends quarantined and unsafe automatic writes gated.
```

### Mistral Vibe (vibe -p)

```
**1. Changes, and what I drop from round 1**

- `base_snapshot_hash` cannot drive a three-way merge. Store the base *value* per pushed field (or per field-group). A hash only detects drift.
- Outbox row needs the intent value and `next_at`, not just `payload_hash`; a hash invites "skip identical writes", which is wrong under last-write-wins.
- Ownership should be a map plus a default, with a review TTL — unreviewed proposals otherwise block forever.
- Drop from round 1: version vectors for both-changed detection (updatedAt + base value is enough), the typed method per capability (make capabilities data checked at intent time), and `full-scan` as a *feed kind* — that is reconcile, a scheduled job, not a pull stream.

**2. Two most likely wrong or over-built**

- `sync_inbox`. Over-built: a second table with its own lifecycle. Smallest correct version: proposals keyed `(binding, remote_id, field, remote_version)` written directly during pull-apply, with idempotent insert-or-ignore.
- Three-way merge. Most likely wrong. Smallest correct version: field-level base value; if remote value ≠ base and local value ≠ base → proposal, no merge. No diffing until you actually own description text.

**3. Where it breaks**

- Durable Objects: one object serializes the whole engine — a slow backend blocks every binding on the input gate. Alarms are your only sub-minute timer, and they do not give you a lease across restarts; the lease must be storage-backed with an expiry. SQLite writes per object are serialized.
- Worker-hosted instead: cron is 1/minute, so 60s debounce and short backoff do not fit; subrequest and 6-connection caps throttle full reconcile.
- No-idempotency, LWW APIs: the correlation marker only works where you control free text (comments). Creates on APIs that reject or silently drop unknown fields cannot be reconciled — retry after timeout duplicates, so creates must default to *no automatic retry*, surfaced to the doctor. LWW also makes per-entity ordering moot: queued edits to one field collapse, and absent versions every pull is value-equality plus updatedAt, with ambiguity going to review.

**4. 7/10.** Ship it, after the base-value fix and deleting `sync_inbox`.
```

### DeepSeek 4.1 Flash (flash-seat.sh)

```
1. **Changes / drop:** Keep the engine, but add an explicit `sync_conflict/review` table and a minimal review UI; otherwise “proposed revision” becomes an inbox state nobody resolves. Make ownership + tombstone behavior binding data. I’d group outbox intents for creates/comments; per-field rows are fine only for scalar field patches. Route each binding to exactly one writer. From round 1, I’d drop the capability-rich “generic connector” ambition and any pretense of clean bidirectional field sync without review: ship Linear-first, one stream, one conflict path.

2. **Most likely over-built:**
   - **The generic backend port.** Smallest correct version: one `LinearAdapter` with `pull(since)`, `push(remoteId,patch)`, `create`, `comment`, `archive`, and a cursor. No descriptor/capability matrix until a second backend proves it.
   - **Correlation-marker “sync doctor.”** Smallest correct version: deterministic marker on create/comment bodies, read-back only for ambiguous timeouts; otherwise mark `needs_review`. No periodic doctor until duplicates occur.

3. **DO/foreign-API breaks:** DO gives serialization, but long pulls/pushes exceed request/CPU/alarm limits and alarms are not cron; chunk work, use alarms, and pin one DO per binding. DO SQLite transactions are local only—external push is not atomic with outbox state, so you still need ambiguous/reconcile states. With no idempotency key + LWW updates, exactly-once is impossible: creates may duplicate; updates can overwrite a remote edit between read and write. Use ETag/version conditional writes where available; otherwise pull-before-push, short overlap, tombstone/full reconcile, and send ambiguous conflicts to review. Never claim exactly-once.

4. **Score: 8/10.** Ship it after shrinking the port and making review resolution a first-class path.
```

## 6. Council outcome

| Seat           | Round 1 | Round 2 | Verdict                                                                                                                    |
| -------------- | ------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| GPT Sol        | 9/10    | 8/10    | Build the engine; one intent per logical mutation; `sending`/`uncertain` before HTTP; one authoritative store per binding. |
| Mistral Vibe   | 8/10    | 7/10    | Build it; store base _values_ not hashes; delete `sync_inbox`; creates never auto-retry without idempotency.               |
| DeepSeek Flash | 9/10    | 8/10    | Build it; make review resolution first-class; shrink the port to Linear until a second adapter proves the matrix.          |

Median round 2: **8/10**, all three say ship (Vibe after two fixes). Unanimous: do not adopt a sync platform; the remote
is a foreign API and the hard parts are side effects, field ownership and review. Disagreement: how generic the backend
port is on day one (Flash: one adapter; Sol/Vibe: keep the port, keep the capability data). Resolution: keep the core
generic (tables, ownership, outbox, cursors) and write one Linear adapter plus one in-memory fixture adapter; add no
capability matrix and no second real adapter until the GitHub Issues slice (B9) needs it.

## 7. Recommendation: build one small generic engine

**PREFERRED.** `packages/sync`, a domain-free core, with the workstream plugin as its first consumer and the backlog's
bespoke loop migrated onto it in the same plan. Not an adopted engine: every candidate replicates a backend you own,
while notrecode reconciles a foreign API it does not control, with per-field ownership and a person's review.

The core, with round 2's corrections folded in:

1. **Tables** (in the consuming plugin's SQLite, per the owner's decision): `sync_binding`, `sync_state(binding,
   stream, cursor, watermark, last_error, last_run_at)`, `sync_link(binding, local_id, remote_id, remote_version,
   base_json)` (last resolved **values** per field or field-group, never a hash), `sync_outbox(id, binding, entity,
   op, intent_json, idempotency_key UNIQUE, state, attempts, next_at, last_error, remote_result)`,
   `sync_proposal(binding, remote_id, field, from_json, to_json, remote_version, state, at)` (insert-or-ignore;
   no second inbox lifecycle), `sync_tombstone`.
2. **One intent per logical mutation**, not per field: fields that must change together travel together; ownership is
   still declared per field (`local | remote | review`, plus a default) as binding data. Creates before comments;
   comments wait until the create is confirmed; serialize per entity.
3. **Push**: the local edit and its intent commit in one SQLite transaction; `state: sending` is persisted **before**
   the HTTP call; an ambiguous answer becomes `uncertain`, pauses dependent intents and goes to review — a create is
   never retried without an idempotency key or a read-back that proves it did not happen. Where the API takes free
   text, a correlation marker in the body makes read-back possible; where it does not, the doctor says so.
4. **Pull**: the page's proposals and its cursor commit together; overlap the window, dedupe by remote id + version;
   a scheduled reconcile is a job, not a feed kind; deletions only from an explicit remote delete or an authoritative
   inventory (starboard's complete-pass rule), never from a partial page.
5. **Review is a first-class path**: one proposed revision per debounce window for tracker→repo edits (the owner's
   decision), one `sync.review` operation listing open proposals with their field diff and age, a TTL so an unreviewed
   proposal cannot block the field forever, and a `--dry-run` preview on every mutation.
6. **Exactly-once is never claimed**: at-least-once delivery plus dedupe at both ends (UNIQUE idempotency key; marker
   read-back; cursor+effects in one transaction). LWW conflicts are surfaced, not merged.
7. **One writer per binding**: a storage-backed lease with expiry (an expired lease cannot fence a request already in
   flight, so `uncertain` is still needed); on a DO, the DO is the writer and Node calls it; HTTP stays outside
   transactions; pulls chunk to respect a Worker's CPU/subrequest limits and alarm cadence.
8. **Never blocks, always says why**: a failed sync writes `last_error` + a hint and warns; it never holds the local
   commit. 60 s debounce from the trigger seam (a `next_at` column plus the existing scheduler); retries with
   backoff/jitter and a per-binding token bucket; one span per sync and per backend call (`sync pull`, `sync push`).
9. **Adapter port**: descriptor with `read/write/create/comment/archive`, `changeFeed: since-cursor | etag-poll`,
   `rateLimit`; `pull → {items, nextPage, checkpoint, complete}`, `push(key, patch)`, `create(patch)`, `comment`,
   `archive`. `changeFeed: full-scan` is dropped: reconcile is scheduled, not a pull mode (Vibe). One Linear adapter
   plus an in-memory fixture; the matrix grows only when B9 needs it.

Slices, if the plan takes this row:

1. `packages/sync` core + two fixture adapters: ownership map, base values, outbox/proposal/tombstone, cursor-in-page
   commit. Failing-first tests: crash between remote success and local commit stays `uncertain`; a page replayed twice
   proposes once; a create whose answer is lost is never retried and is read back once by the doctor.
2. Linear adapter (reuse the GraphQL documents in `plugins/backlog/src/trackers/linear.ts` and the secret-reference
   resolution), fed by B5's fixture; 429 waits, 401 names the secret.
3. Workstream B1–B7 consume the engine; B1's `WorkBackend` becomes the adapter port.
4. Backlog's `syncSource` migrates onto the engine and its bespoke loop is deleted (golden rule 15). Keep the behavior
   tests: tracker text wins, board status wins, a disagreement is an attention row, `recordSync` keeps the error.
5. The doctor + the review surface + `sync.status`; the 60 s debounce and the after-landing trigger.

Not now, and why: Replicache/Zero/Electric/PowerSync/LiveStore/Nango-style adoption (own the backend or run a service);
CRDTs for tracker fields (a status merge is not a decision — keep Yjs/Automerge for shared text only); TinyBase/Triplit
(second store model); `effect/workflow` (first use needs its own proof; `next_at` + triggers is smaller and portable);
memory/config/fleet/tunnel as engines (single-authority state, no remote copy yet).

## 8. Unverified

1. The Linear architecture detail (transaction queue in IndexedDB, writes optimistic, LWW per field, CRDT only for
   descriptions) comes from a 2024 talk write-up ([fujimon](https://www.fujimon.com/blog/linear-sync-engine)), not from
   Linear's current code; scaling details in the later talk were not read.
2. Vibe's round-1 answer was truncated by its headless mode after step 8; the missing tail is not invented here.
3. The starboard README's "offline mutation outbox" is not in the source; treat it as an absent feature, per §1.
4. No latency or memory number for the proposed engine was measured; the 1–2 k line estimate is the council's and the
   slices have to prove the footprint with `verification/bench/` numbers before any budget claim.
5. Linear's actual `updatedAt` precision and cursor semantics were not exercised against the API in this pass (the
   backlog adapter's tests use recorded fixtures); B5's loopback fixture records the real pages.

## 9. Validation pass (2026-12-07 afternoon): the owner's stars, a fresh council, a blind read

The owner asked for more validation before the build: his GitHub stars, a new ask-rephrased round, a two-round council
on the design, and a blind read of the design against the code.

### 9.1 The owner's stars

Source: the owner's GitHub stars, read with `gh api users/astahmer/starred` (5 253 repositories, 2026-12-07). The
starboard API at stars.astahmer.dev answers `401` on `/api/*` and `/mcp` without a token, and no `secret` alias holds one
(`secret search` for board, stars, token, api, mcp: only the starboard app's own GitHub OAuth client, which is not an API
token), so the same list was read from GitHub, which is what starboard imports. Grep for sync, local-first, offline,
outbox, CRDT, replication, optimistic, durable: about 230 hits, most unrelated (async utilities, offline apps). The ones
that bear on this engine and that §3 did not cover, against the same criteria:

| Starred repo                                                                                                                                                                                                                                                                | Model                                                                                                                                                                                       | Conflict rule                                                                                                                                                                                       | Footprint                                                                                | Fit for notrecode                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [pubkey/rxdb](https://rxdb.info/replication.html)                                                                                                                                                                                                                           | Local document DB; replication with **any** backend through three handlers: pull by checkpoint (`updatedAt`+id), push of `{assumedMasterState, newForkState}`, a pull stream with `RESYNC`. | The backend returns the master state of every conflicting write; the client's conflict handler resolves it, master wins by default.                                                                 | A full client DB with its own storage plugins.                                           | **Adapt the protocol, reject the product.** The push shape (expected base + new state, conflicts returned) is the field-scoped conditional push the council asked for; its storage would be a second store beside plugin SQLite, and Linear does not offer a conflict-returning push, so the adapter must emulate it (§9.4 A/B). |
| [git-bug/git-bug](https://github.com/git-bug/git-bug) bridges                                                                                                                                                                                                               | Offline bug tracker in git; `bridge pull/push` to GitHub, GitLab, Jira.                                                                                                                     | Each exported or imported operation carries the remote id as metadata (`markOperationAsExported`, `bridge/github/export.go:481`), so it is never exported twice and an import is never re-exported. | Go CLI; bridge per tracker.                                                              | **Adapt.** The per-operation remote-id mark is the echo-suppression and dedupe rule (our `sync_link` + the remote version our own push returned). The bridge itself is git-bug's data model, not ours.                                                                                                                           |
| [ridafkih/keeper.sh](https://github.com/ridafkih/keeper.sh)                                                                                                                                                                                                                 | Calendar sync across foreign APIs (Google, Outlook, iCloud, CalDAV): a source→destination mapping per event; polling plus optional webhooks that only wake the read.                        | One-way per mapping; an event whose source id vanished is deleted at the destination.                                                                                                               | Bun services + Redis queue.                                                              | **Adapt two rules.** A per-project request budget that keeps headroom for interactive calls (README `GOOGLE_PROJECT_REQUESTS_PER_MINUTE`); webhooks as a wake signal, never as truth. Reject the Redis queue (our `next_at` column).                                                                                             |
| [syncular/syncular](https://github.com/syncular/syncular)                                                                                                                                                                                                                   | Client SQLite + outbox, server-owned commit log; TS and Rust cores checked by one conformance catalog; Workers + D1 server.                                                                 | Server checks each commit.                                                                                                                                                                          | Client + server + protocol.                                                              | **Reject as the engine** (it is the server); **adopt its test discipline**: an in-memory transport with deterministic fault injection and no sleeps (`packages/conformance`).                                                                                                                                                    |
| [evelant/synchrotron](https://github.com/evelant/synchrotron)                                                                                                                                                                                                               | Effect; records actions (mutation + args), rolls back to a common ancestor and replays in a global order; PGlite/SQLite clients, Postgres + Electric server.                                | Replay of app logic, no merge code.                                                                                                                                                                 | Server + Postgres.                                                                       | **Reject.** Replay needs both ends to run our mutation code; a tracker cannot.                                                                                                                                                                                                                                                   |
| [yielded-dev/sync](https://github.com/yielded-dev/sync)                                                                                                                                                                                                                     | Effect; shared state on a server, Schema-defined actions, Cloudflare Worker/DO SQLite host, IndexedDB clients.                                                                              | Server rules decide.                                                                                                                                                                                | Several packages; beta.                                                                  | **Reject for this need** (syncs a backend you own); **watch** for the web client's own state, as §3 says of LiveStore.                                                                                                                                                                                                           |
| [kndwin/warp](https://github.com/kndwin/warp)                                                                                                                                                                                                                               | Effect; shapes served from your SQL tables through a trigger-fed change feed into live client collections with optimistic writes.                                                           | Server-authoritative; pending writes settle.                                                                                                                                                        | Unpublished workspace packages.                                                          | **Reject** (read path from a database you own).                                                                                                                                                                                                                                                                                  |
| [TimMikeladze/reflectdb](https://github.com/TimMikeladze/reflectdb), [tanishqkancharla/tandem](https://github.com/tanishqkancharla/tandem), [typeonce-dev/sync-engine-web](https://github.com/typeonce-dev/sync-engine-web)                                                 | Client↔own-server engines: per-row ops with HLCs (reflectdb), Replicache-style mutators and pokes (tandem), Effect + Loro CRDT (typeonce).                                                  | LWW/merge/server or custom (reflectdb); server mutators (tandem); CRDT (typeonce).                                                                                                                  | Library + your server.                                                                   | **Reject**, same reason as Replicache (§3): they own both ends. reflectdb's per-column resolver config is the same idea as ownership-as-data.                                                                                                                                                                                    |
| [wzhudev/reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine)                                                                                                                                                                                 | A reverse-engineering of Linear's own engine: a global `lastSyncId` total order, transactions, delta packets, sync groups.                                                                  | Server total order (closer to OT than CRDT).                                                                                                                                                        | Write-up.                                                                                | **Evidence, not code.** Confirms §8.1's claim that Linear's engine is server-ordered; nothing to adopt, since we are a client of Linear's public API, not of its sync protocol.                                                                                                                                                  |
| [super-productivity](https://github.com/super-productivity/super-productivity) issue providers                                                                                                                                                                              | Imports issues assigned to you from Jira, GitHub, GitLab, Linear…; worklogs pushed back.                                                                                                    | ⚠ _(not traced in code)_                                                                                                                                                                            | App feature.                                                                             | **Reject.** One-way import plus worklog export; no field ownership.                                                                                                                                                                                                                                                              |
| [dbos-transact-ts](https://github.com/dbos-inc/dbos-transact-ts), [restate](https://github.com/restatedev/restate), [openworkflow](https://github.com/openworkflowdev/openworkflow), [cevr/effect-encore](https://github.com/cevr/effect-encore), trigger.dev, Temporal     | Durable execution: workflows whose steps are checkpointed in a database or a server.                                                                                                        | None (not a conflict model).                                                                                                                                                                        | A Postgres (DBOS) or a server (Restate, Temporal), or `@effect/cluster` (effect-encore). | **Not now**, same as S3: the outbox row with `sending`/`uncertain` is the one durable step this engine needs; a workflow runtime adds a service or a cluster.                                                                                                                                                                    |
| [vlcn-io/cr-sqlite](https://github.com/vlcn-io/cr-sqlite), [evoluhq/evolu](https://github.com/evoluhq/evolu), [loro-dev/loro](https://github.com/loro-dev/loro), [orbitinghail/sqlsync](https://github.com/orbitinghail/sqlsync), [amark/gun](https://github.com/amark/gun) | CRDT SQLite / CRDT docs / rebase-on-server SQLite.                                                                                                                                          | Automatic merge (per-column LWW clocks in cr-sqlite).                                                                                                                                               | Native extension or WASM.                                                                | **Reject for tracker fields** (§3's CRDT row). Vibe's round-1 use of cr-sqlite's per-column clocks to _detect_ divergence is what the stored base value already does without an extension.                                                                                                                                       |

Also starred and already in §3 or its "also read" list: ElectricSQL (+ pglite, the TanStack DB starter), PowerSync,
Zero (hello-zero, ztunes, drizzle-zero, orez), LiveStore, TinyBase, Triplit, Yjs/Automerge/hypermerge, WatermelonDB.
Not relevant on reading: Litestream and LiteFS (replicate one SQLite, no remote API), Dexie, localForage, synceddb
(IndexedDB wrappers), durable-streams and S2 (an append-only transport, not a reconciler).

**What the stars change:** no adoptable engine (every engine starred syncs a backend its user owns); three rules to
take that the morning pass missed — RxDB's push shape, git-bug's per-operation remote-id mark, keeper.sh's request
budget with interactive headroom — and syncular's deterministic fault-injection testing.

### 9.2 ask-rephrased, round 1 verbatim (neutral need, no design shown; prompt in §9.6)

#### Claude Opus 5.5 (`claude -p`)

```text
OUGABOUGA

**SHOWCASE**

A. Designs to copy (from memory, not checked)
1. ⚠ **Kubernetes controller reconcile**: copy level-triggered `reconcile(key)` that reads desired and observed state and is safe to repeat, plus a work queue with backoff. Skip informers and watch streams.
2. ⚠ **Unison / git three-way merge**: copy one stored **base** snapshot per entity, then compare `local` vs `base` vs `remote` per field. Skip whole-file merges.
3. ⚠ **Replicache / Linear sync protocol**: copy a local mutation log with monotonic ids, a per-source cursor, and a push that is safe to retry. Skip the client-cache layer and the server it assumes.
4. ⚠ **Transactional outbox**: copy writing the outbox row in the same SQLite transaction as the local edit. Skip the broker.

B. Recipe
1. Tables in the extension's existing SQLite file: `entity(local_id, remote_id, kind)`, `base(local_id, field, value, remote_version)`, `outbox(op_id uuid, local_id, op, payload, attempts, last_error, next_at)`, `cursor(source, value, full_scan_gen)`, `proposal(local_id, field, theirs, base, status)`.
2. Local edit: domain write plus outbox row in one transaction, then return. Never touch the network here.
3. Push: send outbox rows oldest first. On success, update `base` and delete the row in one transaction. On failure, store the reason and backoff in the row so the error is visible.
4. Pull: read changes since the cursor and merge per field using the owner map. Tracker-owned field: apply. Repo-owned field the tracker changed: write a `proposal` row, never overwrite.
5. Deletes: tag every entity seen in a full scan with that scan's generation number. Tombstone only after a full scan **finishes**. A delta read never deletes anything.
6. Scheduling: one `tick({ budgetMs })` that does a bounded slice of work and stores its cursor. Run it from a `setInterval` loop on laptop/server and from alarms in the actor.

C. Adopt vs write
1. Adopt (ElectricSQL, PowerSync, CRDTs): they assume both sides run their sync server, they have no field ownership, and they would add a service. They don't fit.
2. Write a small engine (~1–2k LOC): the risks are a loop that never settles, unbounded outbox growth, and cursor bugs. Cover them with tests that kill the process at every step. **Recommend writing.**

D. Idea you'd miss
1. Make identity exist before the network call. Put `op_id` in the issue body or comment as a hidden marker, e.g. `<!-- sync:op_id -->`. After a crash, search the tracker for that marker before creating again, so a create without an idempotency key cannot duplicate. Linear also accepts a client UUID on create; ⚠ check that.

**FEEDBACK NEEDED**
1. Can the edge actor do a full scan within its CPU budget, or must scans be paged across several alarms? This decides how deletion generations are stored.
```

#### GPT 6.2 Sol (`codex exec -s read-only`)

```text
OUGABOUGA

**SHOWCASE**

Write a small reconciler backed by each extension’s SQLite. Guaranteed completion without duplicate creates or comments requires tracker cooperation.

1. **Borrow three designs.**
   1. **Transactional Outbox** makes local edits and queued work atomic. Copy the shared transaction. Skip the broker and change-data capture.
   2. **CouchDB replication** makes pulls resumable. Copy checkpoints and tombstones. Skip revision trees.
   3. **Kubernetes controllers** converge desired and observed state. Copy keyed reconciliation. Skip the control plane.
2. **Record.** Share one engine across local and tracker adapters. Store stable IDs, remote bindings, ownership, synced versions, outbox, cursors and errors. Commit board edits with their outbox entries. Replay Git commits and rescan saved Markdown. Return from saves once the local edit is durable.
3. **Push.** Persist an exclusive claim before sending. Patch repo-owned fields with revision preconditions where supported. Acknowledge only the version sent. Use provider idempotency keys or retrievable operation markers for creates and comments. A timeout can hide a commit. Recover by reading back the marker. Resend only with valid deduplication or proof the first attempt cannot commit. Show unresolved operations as blocked with a reason.
4. **Pull.** Commit observations and cursors together. Overlap, deduplicate and periodically rescan for weak cursors. Delete only from authoritative tombstones or complete, consistent snapshots. Import tracker-owned fields. Turn repo-owned edits into deduplicated review proposals against the last synced version. Capturing every direct tracker edit requires lossless remote history. An enforced proposal action can provide that guarantee where history is missing.
5. **Schedule.** Wake on saves and webhooks. Run bounded batches with laptop timers or actor alarms. Keep a recovery wake armed. Persist retry times and honor `Retry-After`.
6. **Failure modes.** Replication engines assume cooperative peers. Workflow services add infrastructure and can redeliver writes. A small engine owns the recovery bugs, especially skipped pages, stranded claims and duplicate sends.
7. **Shadow the board migration.** Feed live observations to the new adapter and compare its intended writes with the old loop before switching writers.
```

#### DeepSeek 4.1 Flash (`flash-seat.sh`, opencode-go-mathias)

```text
**1–2. Designs to borrow**
- **CouchDB/PouchDB replication protocol:** copy checkpointed pull/push, per-item revisions, tombstones, resumable cursors. Skip multi-master conflict resolution.
- **Transactional outbox/inbox + idempotent consumer:** copy “local write and outbox commit in one SQLite transaction,” at-least-once push, dedupe keys, retry state. Skip a broker.
- **CalDAV/CardDAV sync:** copy `sync-token`, ETags/`If-Match`, conditional updates, and “missing only after full scan.” Skip XML.
- **Automerge/CRDT change logs:** copy durable local change log and deterministic replay. Skip CRDT merge for owned fields—ownership and reviewable proposals are simpler and safer.

**3. Good step-by-step**
- **Data model:** `objects(local_uuid, remote_id, kind, fields_json, remote_version, deleted)`, `field_owner`, `outbox(op_uuid, object, kind, payload, idempotency_key, state, attempts, next_at)`, `inbox(remote_key)`, `checkpoints(provider,cursor)`, `proposals`, `tombstones`, `sync_failures`.
- **Push:** local edits commit object + outbox atomically. Worker claims outbox, sends. For creates/comments persist a hidden marker/idempotency key before the call; after ambiguous failure, search remote for the marker and reconcile. Record remote IDs. Failures are rows with reason.
- **Pull:** page remote changes; apply remote-owned fields directly; convert edits to repo-owned fields into `proposals`. Dedupe by remote ID+version. Save cursor only in the same transaction as applied data.
- **Conflicts:** owner wins application; non-owner edits never overwrite. Deletions require explicit tombstone or full-scan confirmation with grace, never one partial page.
- **Crash safety:** WAL, transactions, no network inside transactions, leases/claims, idempotent keys, durable cursors.
- **Scheduling:** one alarm-driven scheduler, separate push/pull, per-provider rate limits, exponential backoff+jitter, fairness, CPU budget.

**4. Write a small engine.** Existing engines impose CRDT/multi-master semantics, need extra services, or fail foreign-API idempotency and field ownership. Small-engine failure modes: duplicate creates/comments, cursor bugs, starvation, unbounded outbox, schema drift. Mitigate with a fake flaky API, fault injection, and per-object state machines.

**5. Idea:** make every remote create/comment carry a deterministic hidden marker and make reconciliation-by-search a first-class step, even when the tracker has no idempotency key.
```

#### Mistral Vibe (`vibe --prompt-file`)

```text
## 1–2. Borrow from four, copy narrowly

| Source | Copy | Skip |
|---|---|---|
| CouchDB/PouchDB replication protocol | Per-peer `since` checkpoint; "changes feed is a hint, refetch the doc"; **only advance a cursor on a fully consumed page**; generation counters for deletions | Rev trees, multi-writer winner rules, Couch as a dependency |
| CR-SQLite (Vlcn) | Per-**column** clocks inside one SQLite file — the cheapest substrate for "each field has an owner", works in an edge actor | Automatic LWW merge on owned fields; use clocks only to *detect* divergence, not resolve it |
| Transactional outbox / Temporal-style activity contract | One row = one unit of work with a client-generated UUID; at-least-once delivery, at-most-once effect keyed by that UUID | A workflow server, a queue, retries-as-code |
| Joplin sync | Conflict *copies* instead of overwrites — the exact shape of "proposed change" | E2EE, its item metadata |

## 3. The usual build order

- Schema: `objects`, `fields(obj, name, value, owner, base_rev)`, `shadow(obj, name, value)`, `links(local_id, remote_id, project)`, `ops(id, kind, payload, state, attempts, next_at, error)`, `cursors(peer, scope, value)`, `seen(peer, remote_id, gen)`.
- Pull: enumerate fully → bump `gen`; deletions only between two *complete* generations; owned-field drift in `shadow` becomes an `op(kind=propose)`, never a write.
- Push: claim op in a transaction, commit, then network. On success record `remote_id`; on crash, reconcile by search.
- Conflicts: resolve per field by owner, never by timestamp.
- Crash safety: single writer, one transaction per state transition, `WAL` + `synchronous=FULL`, ops immutable and append-only.
- Scheduling: one scheduler; edge actor sets an alarm at `min(next_at)` and yields after N ops with a resumable cursor.

## 4. Engine or small one

Adopting: CR-SQLite/Replicache assume you own both ends — no field ownership, no partial-read deletion rule; Electric/PowerSync want Postgres plus a service; all of them hide the foreign API's ratchets. Writing small: you will hit delete-from-partial-read, duplicate creates, skipped cursors, and unbounded op tables — mitigated only by a crash-point replay simulator.

## 5. The idea you would miss

Use **git itself as the op log**: the commit SHA (or content hash) is your idempotency key and durable queue, so you sync commits, not files. For tracker creates with no idempotency key, write the UUID as a hidden marker in the remote body/label first — a crashed create is then reconciled by searching for its own marker.
```

### 9.3 ask-council round 1 verbatim (design revision 1 shown)

#### Claude Opus 5.5 (`claude -p`)

```text
OUGABOUGA

**SHOWCASE**

**A. Findings, worst first**

1. ⚠ **Edit capture doesn't match the source of truth.** The repo's state lives in git files, not SQLite. So "local edit + intent in one transaction" has nothing to hook into, especially across branch switches, merges and rebases. Instead, compute intents with a level-triggered diff of the repo tree against `base_json`, then write them to the outbox. The diff is the reconciler, and the outbox only holds what it emits.
2. ⚠ **Echo loop.** When a pull brings back your own push, it can look like a remote edit to a repo-owned field and create a bogus proposal. Store the push result's `remote_version` in `base_json` atomically, and skip versions you wrote yourself. This is git-bug's "mark with remote id" idea.
3. ⚠ **Blind push clobbers unseen tracker edits.** A tracker edit that lands between your last pull and your push gets overwritten and never becomes a proposal. Take RxDB's assumedMasterState idea: before writing, read the current remote value and compare it with base (Linear's `updatedAt`, ETag/If-Match where it exists). On a mismatch, create a proposal instead of pushing.
4. ⚠ **No stable identity.** If a Markdown item is renamed or moved, it looks like a delete plus a create. Put a stable id in the file, such as frontmatter or an HTML comment.
5. ⚠ **No rate-limit budget.** Borrow keeper.sh's budget that reserves headroom for interactive calls. Bulk reconcile can otherwise starve them.
6. ⚠ **Proposal TTL has no defined outcome.** Decide what expiry means: auto-reject and re-baseline, or escalate. Without that, the TTL itself is ambiguous.
7. ⚠ **Ownership-map changes aren't versioned.** Changing a field's owner should trigger a re-baseline.

**B. Prior art to take**

1. Kubernetes: desired state, observed state, diff. This replaces edit capture (A1).
2. RxDB: assumedMasterState as the precondition on every push (A3).
3. git-bug: remote-id marks for echo suppression (A2).
4. keeper.sh: rate-limit budget (A5).
5. Optional: Linear webhooks only as a "wake up" signal. The pull cursor stays the truth.

**C. Drop from the first slice**

1. `sync_tombstone`: archive happens only on an explicit delete in the repo.
2. Comments.
3. The 60 s debounce batching: one proposal per review is fine for now.
4. Dry-run for every mutation: keep it only for the reconcile plan.
5. Leases on the laptop: keep one process per binding there; the actor is the writer at the edge.
6. Proposal TTL, until A6 is decided.

**D. Score**

1. 6.5/10. The bones are right: ownership as data, `uncertain` state, no exactly-once claim, cursor and proposals committed together.
2. The change that raises it most: make sync a level-triggered three-way reconcile (repo vs `base_json` vs remote, with a precondition check on push). That fixes A1, A2 and A3 at once and gets it to about 8.5.

Unverified: everything above is design reasoning from knowledge only. Nothing was run.

**FEEDBACK NEEDED**

1. Which git ref is the "local" state the sync reads from: the default branch only, or the working tree?
2. Does a reviewable proposal land as a git branch/PR, or in a UI inside the tool?
```

#### GPT 6.2 Sol (`codex exec -s read-only`)

```text
OUGABOUGA

**SHOWCASE**

1. ⚠ **Critical · biggest gain.** Make `push` conditional on the expected remote version and return current remote state on conflict. Take the precondition from CalDAV and the conflict response from RxDB. An unconditional push can erase a tracker edit before pull records it. A proposal for every edit also requires replayable history. Gate automation on the tracker’s actual guarantees.
2. ⚠ **Critical · Git recovery.** Git and SQLite commit separately. Reconcile a chosen Git ref by stable item ID, then commit the scanned ref and deterministic intents together in SQLite. For inbound changes or approvals that write Git, persist a replayable apply intent and check the expected ref before writing.
3. ⚠ **High · ambiguous writes.** Recover orphaned `sending` rows as `uncertain`. A correlation marker can confirm a create. An empty lookup can reflect indexing lag or a request still running. Retry with the same valid provider key or proof the first request ended without applying. Fence SQLite commits with a lease epoch and keep dependent writes paused. Promise durable intent and provider-specific deduplication.
4. ⚠ **High · pull and review.** Advance each field’s base only on confirmed agreement. Give proposals a unique key over binding, remote ID, field and version. Recheck both sides at approval. Commit page progress with inbound effects or their durable apply intents. Advance the completed-window checkpoint after the final page. Infer deletion only from a consistent, complete inventory.
5. **First slice.** Keep one tracker, explicit field ownership, create/update, manual review and uncertain-outcome resolution. Defer debounce, TTL, implicit defaults, inferred deletes and outbound comments. Borrow keeper’s quota headroom for interactive calls if they share the sync quota. Test crashes on both sides of the remote mutation and replay of the same pull page.
6. **7/10.** The outbox and ownership split are sound. I’d ship the first slice once Git replay and the tracker’s conflict guarantees are verified.
```

#### DeepSeek 4.1 Flash (`flash-seat.sh`, opencode-go-mathias)

```text
Sound in shape, not yet shippable. Ranked findings:

1. **Conflict protocol underspecified.** `base_json` + `remote_version` must be sent on push as RxDB-style `assumedMasterState` and enforced with CalDAV-style `If-Match`/ETag. Accepting a proposal must atomically update base, local value, and outbox. Define local-edit-vs-pending-proposal rebase/reject or you risk lost updates.
2. **Deletes are the dangerous gap.** Specify delete ownership, remote-delete-vs-local-edit, local-delete-vs-remote-edit, tombstone retention, and inventory completeness. A remote delete of an item with local edits should propose, not erase.
3. **Outbox dependency pause can wedge an entity.** Add blocked/TTL/manual-resolution state and scope pauses per entity. Hidden correlation markers are fragile; use provider idempotency where possible and treat read-back as best-effort.
4. **Pull dedupe by `remote_id+version` is too coarse** for comments/append-only/multi-field changes. Add operation IDs and a unique proposal key. Advancing the cursor is safe only if proposals are durable/regenerable.
5. **Connector hygiene missing:** rate-limit budget with interactive headroom, token refresh, webhook verification/backfill, retry jitter.
6. **Lease/uncertain handling is reasonable**, but multi-writer lease + edge actor is over-built for v1; the expiry-fencing caveat is correctly noted.
7. **Over-built for first slice:** comments, archive/deletes, inventory reconcile, TTL/debounce batching, dry-run, multi-writer lease, capability matrix.

Take from prior art: RxDB’s assumed-master-state conflict response; git-bug’s operation-level remote-id markers; keeper.sh’s reserved rate-limit headroom and inventory deletes; Kubernetes level-triggered reconcile with feeds as optimization; CalDAV `If-Match`/sync-token. Add Nango-style auth/token/webhook plumbing.

Drop for v1: comments, archive/delete, inventory, TTL/batching, dry-run, lease, capability matrix. Ship one tracker, creates/updates, local-owned push, remote-owned pull, proposals for remote edits to local fields, manual accept/reject, in-memory fixture.

**Score: 6/10 — do not ship the whole design as v1.** Biggest raise: cut v1 to a single-writer, one-tracker, create/update-only slice with conditional writes and explicit delete semantics deferred.
```

#### Mistral Vibe (`vibe --prompt-file`)

```text
**Sound in shape — the failure model is right (persisted `sending`, `uncertain`, at-least-once + dedupe, no deletes from partial pages). The weaknesses cluster in one place: what a send actually contains.**

**Critical**
- The outbox stores `intent_json`, not the patch. At send time you derive the patch from *current* local state, so an edit between enqueue and send either ships unapproved or gets lost. Persist `patch_json` + `expected_base_json` + `expected_remote_version` at enqueue; then a send is a pure replay and `uncertain` resolves deterministically instead of by human review.
- No both-changed rule. State it: local ≠ base ∧ remote ≠ base → proposal. Also define "no base" (first sync) — otherwise every field reads as local-owned.
- `base_json` must advance on *applied remote* changes too, not only on acks, or base drifts and every pull re-proposes.
- Parent/child ordering across entities (item create before issue create, comment after parent) is unstated. Per-entity serialization doesn't give you it; you need `depends_on` or explicit phases.
- Review TTL must expire *proposals*, never unblock paused pushes. Releasing a dependent after an `uncertain` create is a guaranteed duplicate.

**Missing**
- A rate-limit budget with reserved headroom plus 429/`Retry-After` handling — keeper.sh's one genuinely transferable idea. `next_at` is scheduling, not a budget.
- Dead-letter + requeue command; `intent_json` schema version (old intents replay after an adapter upgrade); per-binding counters: pending, uncertain, oldest proposal age.
- Local-owned deletion → archive intent; a complete inventory pass must *propose*, not delete, for local-owned entities.
- Correlation marker: strip on import, never in user-editable fields, or it leaks into their markdown.

**Over-built for slice 1**
- Storage lease → one advisory lock row (the edge already serializes).
- `sync_tombstone` → soft-delete column.
- 60 s batching, dry-run on every mutation, watermark overlap tuning, per-stream cursors.

**Take from prior art**
- RxDB's wire shape (patch + `assumedMasterState` + server-reports-conflicts) *is* your three-way merge, already debugged — use it as the contract.
- git-bug's "mark exported ops with the remote id" as the link table.
- CalDAV `If-Match` as the push precondition.

**Drop** the generic-library framing. Build the Linear adapter and one consumer inline; extract after the second tracker.

**Score: 6.5/10.** Highest-leverage change: persist the resolved patch plus expected base/version at enqueue, and make one `resolve()` the only writer of `base_json`.
```

### 9.4 ask-council round 2 verbatim (revision 2)

#### Claude Opus 5.5 (`claude -p`)

```text
OUGABOUGA

**SHOWCASE**

**A. Still wrong, worst first**

1. ✗ **Version is per entity, ownership is per field.** Linear's `updatedAt` covers the whole issue. If someone changes the assignee, every pending push for the title fails its version check and becomes a false proposal. On a mismatch, re-read the remote and compare each local-owned field to `expected_base`. Raise a proposal only when one of those fields really changed. Otherwise rebase the intent: re-freeze it with the new version and send it.
2. ✗ **Accepting a proposal advances base too early.** Accept means the repo has to change, which takes a commit. If `resolve()` advances base before the scanned ref contains that commit, the next scan sees the old local value ≠ base and pushes it back. Fix: accept records a pending repo edit, and base advances only when a scanned ref contains it. Reject queues a new conditional push of the local value.
3. ✗ **Superseding stale intents is not defined.** `intent_version` exists, but no rule uses it. A newer scan should replace a `pending` intent for the same (local_id, field). If the local value goes back to base, cancel the intent. An intent already `sending` stays as it is.
4. ✗ **Ref rewinds.** A force-push or rebase makes the scanned ref go backwards, so its old values look like local edits and get pushed. Scan only refs that descend from `scanned_ref`. A non-fast-forward ref pauses the binding until a person confirms.
5. ✗ **Duplicate ids.** Copy-pasting a node copies its immutable id, so two local nodes map to one remote issue. Reject that scan and store it as `last_error` with a hint. Local work stays unaffected.
6. ⚠ **Both sides changed to the same value.** This case is missing from the rules. Advance base silently; don't raise a proposal.
7. ⚠ **Proposal key.** UNIQUE on (…, remote_version) creates a new proposal every time the remote is edited again. Keep one open proposal per (binding, remote_id, field) and update `to_json` in place. Also add UNIQUE (binding, remote_id) on `sync_link`.

**B. Drop from my previous view**

1. The laptop lock row with an epoch. `BEGIN IMMEDIATE` is enough for a single process; add the lock only when a second writer process exists.
2. The rate budget with interactive headroom. Honoring Retry-After is enough for v1.
3. The hidden-marker fallback. Linear accepts client UUIDs on create, so read back by that id.
4. Talk of If-Match. Linear's GraphQL API has no conditional update, so read-then-write is the real v1 path. Document that race as the only one.

**C. Score: 7.5/10. I'd ship it once A1 and A2 are fixed.**

The change that would raise it most is A1: a field-level rebase on version mismatch. Without it, normal edits by the team on the tracker will flood the proposal queue, and people will stop trusting proposals.

**FEEDBACK NEEDED**

1. How does accept produce its repo change: does the engine write the commit itself, or does it hand the edit to the consumer's adapter? This decides where base advances in A2.
```

#### GPT 6.2 Sol (`codex exec -s read-only`)

```text
OUGABOUGA

## SHOWCASE

1. ⚠ **P0 · Lost tracker edits.** A title edit can land between the `updatedAt` check and the write, then disappear. Require provider-enforced compare-and-set for updates to existing issues. If every edit needs a proposal, require durable field history too. Polling sees only snapshots.
2. ⚠ **P1 · Stale intents.** A frozen push can outlive a newer git edit or an open proposal. Supersede unsent intents, recheck generation and proposals at dispatch, and pause the issue while a send is uncertain. On version mismatch, reread the affected fields against the frozen base. An assignee-only change calls for a replacement intent with a fresh precondition.
3. ⚠ **P1 · Review races.** Bind each review to the repo and tracker values shown. Supersede stale proposals. Accept through a recoverable git ref compare-and-swap and finalize after verifying the commit. If rejection means restore, enqueue a conditional write against the reviewed tracker version even when the git ref stays unchanged.
4. ⚠ **P1 · First link and recovery.** Adopting existing issues during migration can erase tracker edits. Propose initial differences. Persist client IDs before creating issues and recover by exact ID where supported. A missing search marker leaves the create uncertain.
5. ⚠ **P2 · Scan gaps.** Resume bounded chunks against a pinned git commit. Use a provider cursor or stable pagination with a tie-breaker and periodic repair. Require authoritative deletion evidence. Schedule scans even with an empty outbox.
6. **Drop from round one.** Narrow echo suppression to values confirmed for fields the push actually wrote. Process unrelated tracker fields in the same response. Cut `depends_on` and laptop epoch takeover from v1. Use one runner per binding and one unresolved write per issue. SQLite epochs fence database commits only.
7. **7/10. Hold this version.** Ship creates, pulls, and proposals after crash-recovery checks. The biggest improvement is making atomic conditional writes a required adapter capability for automatic updates.
```

#### DeepSeek 4.1 Flash (`flash-seat.sh`, opencode-go-mathias)

```text
1. Ranked issues:
- Critical: entity-level `remote_version` is not field conflict. A remote assignee/priority change can bump Linear’s updatedAt; then a repo-owned title/status push mismatches and becomes a proposal even though the local-owned field did not conflict. Conflict must be field-scoped: read current remote, compare only local-owned fields to frozen `expected_base_json`; use If-Match/read-before-write only as a race guard; merge remote-owned fields into base.
- Critical: an accepted proposal can advance base before the repo edit lands. If accept only resolves, the next scan sees local ≠ base and pushes the old repo value. Acceptance must be two-phase: enqueue/await the local-source edit (git commit/PR), verify the scanned ref value, then advance base.
- High: intent ordering/coalescing. Multiple frozen patches for the same entity/field need per-entity sequencing or coalescing and `depends_on`; otherwise out-of-order sends can regress.
- High: delete semantics conflict. v1 says create+update, but §6 mentions archive on explicit local removal. Remove deletes from v1 or require an explicit tombstone.
- Medium: `uncertain` lacks an operator resolution workflow/audit. Add explicit retry/accept/abandon and actor recording.
- Medium: rate budget must be per API key/workspace, not per binding; multiple bindings share Linear limits.
- Medium: stable-id validation/migration for human edits/duplicates; full-tree diff may exceed edge CPU—snapshot ref, cap entities/fields per run.

2. Drop: global `remote_version` as the semantic conflict token; hidden-marker/auto exactly-once fallback; comments/TTL/batching/inferred deletes; the illusion that proposal acceptance is a pure engine state transition without a local-writer contract. Keep client-generated IDs and If-Match as race guards.

3. Score: 7/10. Not ship as-is. The one change raising it most: field-scoped conditional push—read current remote, compare only local-owned fields to `expected_base_json`, write if unchanged, merge remote-owned fields, and use version/If-Match only to narrow the race.
```

#### Mistral Vibe (`vibe --prompt-file`)

```text
**1. Ranked gaps**

1. **No convergence step after a confirmed push (severe).** `base` records what we sent, but trackers normalize: Linear rewrites markdown, trims titles, canonicalizes workflow-state names, re-renders checklists. `local ≠ base` then holds forever — endless re-push, or a silent rewrite of the user's file. Fix: on confirm, `base := returned canonical value` *and* rewrite the mirror to it. Related: checklist item ids carried as invisible markers mutate the field itself, so id survival through remote rendering must be proven before shipping, or markers go.
2. **Field granularity vs entity-wide versioning (severe).** `field` is flat; a whole checklist is one description, so any remote description edit collides with any local item edit. `If-Match`/`updatedAt` are per-entity, so a remote assignee change invalidates an unrelated title push — proposal storms. Fix: JSON-pointer paths with per-item ids, and compare *only the patched fields* against frozen `expected_base` after a fresh read; keep `If-Match` as a cheap pre-guard, not the conflict oracle.
3. **The edge actor cannot read a git ref (high).** No git, short CPU budget. Needs a pre-materialized snapshot (one JSON blob per commit, built on push/CI); `scanned_ref` becomes the snapshot id. Also pin run order: pull → resolve → scan → enqueue → push, or base advances mid-diff.
4. **Proposal lifecycle underspecified (high).** No supersession when local or remote changes again under an open proposal, and no accounting of *blocked* local intents — nothing is enqueued, so pending counts hide them. Add blocked-intent count/age, invalidate on new base.
5. **`uncertain` creates stall `depends_on` subtrees** with no terminal state; add dead-letter + surfacing, jitter on `next_at`, per-run deadline.
6. **Accepted proposal writes the working tree silently** — should be a branch/PR or a distinguishable commit, else the audit trail vanishes. Token storage/scopes unstated.

**2. Dropped from my earlier view:** ETag/`updatedAt` as the concurrency primitive (cheap guard only), assumedMasterState-style whole-object state, and one-lock-plus-epoch fencing on the laptop unless two processes can genuinely run.

**3. 7.5/10 — ship it.** The one change: make convergence explicit and tested (canonical write-back plus a fuzz-until-quiescent property test).
```

### 9.5 ask-council round 3 verbatim (revision 3)

#### Claude Opus 5.5 (`claude -p`)

```text
OUGABOUGA. Rev 3 close. Five holes remain that block v1; the rest can wait.

**SHOWCASE**

**A. Blockers, worst first**

1. ⚠ **Edge actor cannot check ancestry.** F says a scan accepts only refs that descend from `scanned_ref`, but the actor never runs git, so it cannot verify that. As written, a stale or reordered snapshot push looks valid.
   1. Fix: whoever pushes the snapshot also sends `parent_ref` (or the chain since `scanned_ref`).
   2. The actor accepts a snapshot only when `parent_ref == scanned_ref`; anything else pauses the binding.
   3. The laptop path keeps the real git check.
2. ⚠ **Lossy normalizer hides real edits.** "State name → state type" merges different states into one: In Review and In Progress are both `started`, so a real status change never pushes and the tracker can drift for good.
   1. Rule: a normalizer only changes how a value is written (whitespace, Markdown rendering, id ↔ name). It never merges two different values.
   2. Status uses an explicit two-way map (local status ↔ stateId per team), checked at link time.
   3. An unmapped state pauses that entity.
3. ⚠ **A normalizer or adapter upgrade triggers mass writes.** Any change to normalizing or rendering makes every entity differ from base, so the next run pushes to all issues.
   1. Store `normalizer_version` per field in `base_json`.
   2. On a version mismatch, rebuild base from the current remote and local values, with no push. Only a real difference becomes a proposal.
   3. Add a version bump to the property test.
4. ⚠ **"One runner per binding" is not enforced.** H dropped the epoch. If the laptop and the actor both run a binding, `BEGIN IMMEDIATE` does not help across two databases, and you get duplicate creates and outbox replays.
   1. Fix: put a `runner_host` field in the binding config. Any other host refuses to run. This is a config check, not a lock.
5. ⚠ **An accepted proposal can wait forever.** If the lander revision is closed or never lands, the proposal is neither open nor resolved.
   1. Add an `accepting` state with an expiry. On expiry it goes back to `open`, and the metrics show it.

**B. Fine to defer:** history-read lag after a write (re-check once on the next pull), stuck description blobs, comments.

**C. Score: 8/10. I would ship v1** once A1–A4 are fixed; A5 is small.

The change that would raise the score most is the normalizer contract: values are only rewritten, never merged, and each normalizer is versioned. It closes A2 and A3 together, and those are the two ways v1 could write to Linear silently in bulk or silently stop syncing.

**FEEDBACK NEEDED**

1. A1: who pushes snapshots to the actor (CI, a git hook, the lander)? That decides who sends `parent_ref`.
2. Does each Linear team keep its own workflow states? If so, the status map is per team, and moving an issue to another team must pause the entity.
```

#### GPT 6.2 Sol (`codex exec -s read-only`)

```text
OUGABOUGA

## SHOWCASE

1. ⚠ **Linear can erase the edit it must propose.** A checklist edit between preflight and update disappears when the write replaces the description. History preserves a flag but loses the text needed for review. Reject has the same race.

2. ⚠ **An unchanged ref can strand work.** A send of `B` becomes uncertain, then the scan records `C` while the entity is paused. Resolving `B` must trigger reconciliation of `C` even at the same ref. Persist desired state and replan when a send, pull or proposal resolution changes the inputs.

3. ⚠ **Review decisions can go stale.** Bind each decision to a proposal generation covering both reviewed values. Reject compares against the reviewed remote value and closes on confirmed push. Accept needs an idempotent lander request guarded by the reviewed local value and confirmation that the requested change landed.

4. ⚠ **Dispatch needs one live owner.** Atomically claim each intent generation and enforce one dispatcher per binding across hosts and overlapping alarms. The SQLite transaction ends before HTTP. Recheck remote state before retrying uncertain writes and require evidence before advancing base.

5. ⚠ **A push echo can hide an assignee edit.** The returned version can include a tracker-owned change made after preflight. Acknowledge only written fields and reconcile tracker-owned fields even on echoes. Require gap-free pull pagination or periodically refresh linked issues.

6. ⚠ **The actor needs verified ancestry.** Have the trusted materializer verify descent and publish against the actor’s acknowledged predecessor. Bound snapshot ingestion per alarm.

7. ⚠ **Normalization can hide real edits.** Collapsing distinct workflow states into one type can suppress proposals. Surface an error when a write returns a semantically different value, or reconciliation can keep retrying it.

**8/10. Hold v1 as specified.** The biggest improvement is to require atomic remote preconditions for automatic updates, covering the entire description when writing a checklist. With the stated Linear API, that puts automatic updates to existing issues outside v1.
```

#### DeepSeek 4.1 Flash (`flash-seat.sh`, opencode-go-mathias)

```text
1. **Proposal accept/reject lifecycle is still underspecified and blocking.** Accept emits a local change, but there is no durable `pending_accept` state, no correlation key from the emitted change to the later scanned ref/value, no timeout/never-lands behavior, and no rule if the lander edits/rejects it first. Without this, manual accept cannot safely advance `base`. Reject is simpler, but must reuse the same reviewed-version state.

2. **Missing mirror storage/callback for remote-owned fields.** Pulling assignee/priority and applying “unrelated remote changes” at dispatch requires a persisted mirror or a consumer callback plus transaction boundary. `base_json` is a three-way base, not a mirror. As written, remote-owned fields are observed but not actually exposed locally.

3. **Proposal schema contradicts revision 3.** `UNIQUE(binding, remote_id, field, remote_version)` permits multiple open proposals for one field; D requires one open per `(binding, entity, field)` updated in place. Need a partial unique index on open state plus `updated_at`/supersede rules. Also represent remote entity deletion as a proposal type, or explicitly defer it.

4. **Edge-actor ref ancestry cannot be validated.** “Accept only refs that descend from `scanned_ref`” needs git ancestry, but the actor never runs git. The consumer must supply a monotonic sequence/parent proof or signed ref generation; otherwise rewind/duplicate detection is impossible in the actor.

5. **Scan/diff is unbounded for short CPU budgets.** A whole-snapshot diff in one transaction may exceed the actor’s alarm budget. Add resumable/chunked scanning or a documented v1 size cap.

6. **Dropping the lock/epoch relies on an unenforced assumption.** `BEGIN IMMEDIATE` is enough only if exactly one runner per binding exists. For v1, enforce that operationally or keep a cheap lease row.

**Score: 8/10.** I would not ship as written; fix 1–3 first. The single highest-leverage change is to make proposal application a first-class durable state machine—pending local apply, scan correlation, timeout, supersede—because that is the core reviewable-write guarantee.
```

#### Mistral Vibe (`vibe --prompt-file`)

```text
## 1. What still blocks v1, ranked

1. **First link has no damping.** G turns every differing local-owned field on every existing issue into a proposal. A real planning tree produces hundreds at once, each manually accepted or rejected. That is the first thing the operator sees. Make first link record-only: compute the diff, store and print it, create zero proposals, promote per entity.
2. **H dropped the lock, not the concurrency.** `BEGIN IMMEDIATE` fences one transaction, not one run. A CLI run and an editor-triggered run scan the same ref; the loser writes second, and its own change comes back through B's history check as a foreign overwrite, manufacturing a proposal against yourself. A lease row (binding, runner, heartbeat) is smaller than the epoch machinery you cut.
3. **Accept has no waiting state.** Accept emits a proposed revision; base advances only when a later ref contains it. In between the proposal is still `open`, so it can be re-accepted, or superseded by its own pending landing. Add `accepted` keyed to the reviewed value, excluded from supersede.
4. **B's description proposal isn't reviewable.** History proves *that* someone overwrote, not what was overwritten, so `from_json` is empty and accept/reject have no defined behaviour. Fix cheaply: A already reads the entity at dispatch — persist that text as `from_json`, and let history only raise the proposal. Everything else in B is sound.
5. **No missed-page recovery.** Cursor plus overlap is the only route to a change; one skipped page is lost silently forever. Add a bounded weekly sweep re-reading every linked `remote_id` and comparing versions.
6. **Vanished ids.** A rename or refactor looks like removal. Deletes are deferred, so say it explicitly: ignore and log. The rewind/duplicate-id check in F doesn't cover this.

## 2. Score

**8.5/10.** A, C, D and E are the right answers to round 2; nothing here is architecturally wrong. With 1–3 fixed I would ship the stated v1 against one real repo, with the fixture adapter as the test bed.

**Highest-leverage single change:** first link as record-only shadow mode, promoted per entity. It removes the only unbounded human workload, and it is the shadow-run you already planned for the hand-written loop — same code, one review gate earlier.
```

### 9.6 What the seats were shown

Every seat ran read-only from a folder outside the repository (`~/.cache/r76-seats`), four in parallel per round. The Opus seat ran through `claude -p` with no tools: this helper is itself a subagent and cannot start one. Round 1 prompt, verbatim:

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.

A small team builds a self-hosted developer tool. It keeps its own state in SQLite, one database per extension. The same code runs as a long-lived process on a laptop or a server, and also inside an edge actor (a single-threaded object with its own embedded SQLite, woken by requests and alarms, short CPU budgets).

They need one reusable mechanism, not one loop per feature, for "anything that has a local state and a remote state". First consumers: a planning tree kept as Markdown files in a git repository, mirrored to a SaaS issue tracker (Linear first, GitHub Issues later), both directions; then an existing local task board that already mirrors to the same trackers with a hand-written loop.

Constraints that matter:
1. Local work never waits on the network and never fails because a sync failed; a failure is visible with a reason.
2. Each field has an owner: the repository owns title, checklist and status; the tracker owns assignee, priority, comments. A tracker edit to a repository-owned field must reach a person as a reviewable proposed change, never an overwrite.
3. The tracker is a foreign API: no transactions with it, rate limits, cursors of varying quality, often no idempotency key on create or comment. Deletions must never come from a partial read.
4. Crashes and restarts at any point must not duplicate an issue or a comment, and must not lose a local edit.
5. Fast and small: no extra service to run, no second database, works on the laptop and in the edge actor.

Questions:
1. Which 2–4 products, libraries or published designs solve this, or something close enough to adapt? Why those?
2. What exactly to copy from each, and what to skip.
3. The usual way to make this good, step by step (data model, push, pull, conflicts, crash safety, scheduling).
4. Adopt an existing engine, or write a small one? Name the failure modes of each.
5. One idea we would not think of.
```

Council round 1 showed the morning research's design (revision 1) plus the prior art of §9.1, round 2 revision 2, round 3 revision 2 plus the delta below; each prompt asked for findings ranked by severity, what to drop, and a score /10. Revision 1:

```text
Proposed design: a small sync engine written in-house (an Effect library over SQL, run against SQLite on a laptop process and inside an edge actor), domain-free; each consumer supplies an adapter and an ownership map.

1. Tables, in the consumer's own SQLite: `sync_binding` (one local↔remote pairing, its ownership map and default); `sync_state(binding, stream, cursor, watermark, last_error, last_run_at)`; `sync_link(binding, local_id, remote_id, remote_version, base_json)` where `base_json` holds the last agreed VALUE per field (not a hash); `sync_outbox(id, binding, entity, op, intent_json, idempotency_key UNIQUE, state, attempts, next_at, last_error, remote_result)`; `sync_proposal(binding, remote_id, field, from_json, to_json, remote_version, state, at)` inserted with insert-or-ignore (no separate inbox lifecycle); `sync_tombstone`.
2. Ownership is data per field: `local | remote | review`, plus a default.
3. One outbox intent per logical remote mutation (fields that must change together travel together), not per field. Creates before dependent updates; comments wait until their create is confirmed; serialized per entity.
4. Push: the local edit and its intent commit in one SQLite transaction. The intent's state moves to `sending` and is persisted BEFORE the HTTP call; an ambiguous outcome (timeout, crash) becomes `uncertain`, pauses dependent intents and goes to review. A create is never retried without a provider idempotency key or a read-back proving it did not happen; a hidden correlation marker in free-text bodies makes read-back possible.
5. Pull: a page's proposals and its cursor commit in one transaction; overlap the window; dedupe by remote id + version. Remote-owned fields apply; a remote edit to a local-owned field becomes a proposal against the base value. Deletions only from an explicit remote delete or a complete inventory pass, never from a partial page; a scheduled reconcile is a job, not a feed mode.
6. Review is first-class: proposals listed with field diff and age, batched into one reviewable change per 60 s debounce window, with a TTL so an unreviewed proposal cannot block a field forever; every mutation has a dry-run preview.
7. Exactly-once is never claimed: at-least-once plus dedupe at both ends.
8. One writer per binding: a storage-backed lease with expiry (an expired lease cannot fence an in-flight request, hence `uncertain`); in the edge actor the actor is the writer; HTTP stays outside transactions; work is chunked to the actor's CPU budget; scheduling is a `next_at` column driven by the host's timer or alarm.
9. Never blocks local work; a failure writes `last_error` with a hint and warns.
10. Adapter port: `pull(cursor) → {items, nextPage, checkpoint, complete}`, `push(remoteId, patch)`, `create(patch)`, `comment`, `archive`; one tracker adapter plus an in-memory fixture adapter first; no capability matrix until a second real tracker.
```

Revision 2 (after council round 1; also pasted into the blind question):

```text
Proposed design, revision 2: a small in-house sync engine (an Effect library over SQL; SQLite on a laptop process and inside an edge actor), domain-free; each consumer supplies an adapter, an ownership map and a function that reads its local state.

1. Level-triggered three-way reconcile. The local source of truth may live outside SQLite (here: Markdown files at a chosen git ref). Each run reads local state at that ref (stable ids: every node and checklist item carries an immutable id in the file), the stored base, and remote state, and computes a pure diff per entity and field. The scanned ref and the intents it produces commit together in one SQLite transaction; an unchanged ref produces nothing.
2. Per field, with an ownership map (`local | remote`, explicit per field, no implicit default):
   - local ≠ base, remote = base, field local-owned → push intent;
   - remote ≠ base, local = base, field remote-owned → apply locally (to the mirror only; the repo never stores tracker-owned fields);
   - remote ≠ base on a local-owned field → proposal (never applied, never overwritten by the next push while open);
   - no base yet (first link) → local-owned fields push, remote-owned fields record; nothing is proposed.
   One `resolve()` is the only writer of `base`: it advances on a confirmed push, on an applied remote change and on an accepted or rejected proposal.
3. Tables in the consumer's SQLite: `sync_link(binding, local_id, remote_id, remote_version, base_json, deleted_at)`; `sync_outbox(id, binding, local_id, op, patch_json, expected_base_json, expected_remote_version, depends_on, intent_version, state, attempts, next_at, last_error, remote_result)` — the patch is frozen at enqueue, a send is a pure replay; `sync_proposal(binding, remote_id, field, remote_version, from_json, to_json, state, at)` UNIQUE on (binding, remote_id, field, remote_version); `sync_state(binding, stream, cursor, scanned_ref, last_error, last_run_at)`.
4. Push is conditional: the adapter sends the patch with the expected remote version (If-Match where the API has it; otherwise a read of `updatedAt` just before the write, with the narrow race documented, and only local-owned fields in the patch). A mismatch turns the intent into a proposal instead of a write.
5. Crash safety: `sending` is persisted before HTTP; an orphaned `sending` becomes `uncertain`; dependents (`depends_on`) stay paused. Creates carry a client-generated id where the API accepts one (Linear's issue and comment create take a client UUID), so an uncertain create is resolved by fetching that id; without it, a hidden marker plus read-back, else a person decides. Never claims exactly-once.
6. Pull: page effects and the cursor commit in one transaction; overlap the window; the remote version our own push returned is recorded in the base, so the echo is not read as a remote edit. No inferred deletes in v1: archive only from an explicit local removal; a remote delete becomes a proposal.
7. One writer per binding: the edge actor is the writer there; on a laptop, one lock row with an epoch fences SQLite commits. Scheduling is a `next_at` column driven by the host's timer or alarm, bounded batches per run, a per-binding rate budget that keeps headroom for interactive calls, Retry-After honored.
8. Observable: per binding counts of pending, uncertain, open proposals and oldest proposal age; a failure stores `last_error` with a hint and never blocks local work.
9. v1 scope: one tracker (Linear), create + update of local-owned fields, pull of remote-owned fields, proposals with manual accept/reject, an in-memory fixture adapter. Deferred: comments, inventory deletes, proposal TTL, batching proposals into one reviewable change per 60 s window, GitHub Issues. The existing hand-written board↔tracker loop migrates later, shadow-run against the old loop before switching writers.
```

Revision 3 delta (after council round 2):

```text
Revision 3 (changes to revision 2 after round 2; everything else stands):

A. Field-scoped conflict check. At dispatch the adapter reads the remote entity; only the fields the patch writes are compared with the frozen expected base. Unrelated remote changes (assignee, priority) are applied as remote-owned, and the intent sends with the fresh version. A mismatch on a patched field becomes a proposal. Entity versions (updatedAt, ETag) are a cheap pre-guard, never the conflict oracle.
B. The write race. Linear has no conditional update, but it has durable per-field history (IssueHistory: fromTitle/toTitle, fromStateId/toStateId, an updatedDescription flag, actor, createdAt). After each write the adapter reads the history entries between its read and its write; a foreign change to a field it wrote becomes a proposal built from history (for the description, whose old text history does not keep, a "overwritten within the write window" proposal naming the actor). Adapters with real compare-and-set skip this. Documented as the only residual race.
C. Intents. One unsent intent per (binding, entity): a newer scan replaces its patch; if local returns to base the intent is cancelled; a `sending`/`uncertain` intent is never replaced and pauses the entity (one unresolved write per entity). `depends_on` is cut from v1 (no cross-entity dependency: checklist items live inside their issue's description). Uncertain intents have explicit operator actions (retry, mark done, abandon), recorded with the actor.
D. Proposals. One open proposal per (binding, entity, field), updated in place when the remote changes again, superseded when either side changes; both sides equal → base advances silently. Accept is two-phase: it emits a local change through the consumer's writer (here a proposed revision for the lander), and base advances only when a scanned ref contains that value. Reject enqueues a conditional push of the local value against the reviewed remote version.
E. Convergence. On a confirmed push, base := the value the tracker returned. Each field has an adapter-declared normalizer (whitespace, Markdown rendering, state name → state type) used for every comparison, so tracker canonicalization never loops; a property test runs random edits on both sides to quiescence and asserts the second run makes no call.
F. Local input. The consumer gives the engine a snapshot (entities with ids and field values) and the ref id it came from; on the laptop it is read from git, in the edge actor it is a materialized snapshot pushed with its ref id (the actor never runs git). Scans accept only refs that descend from `scanned_ref`; a rewind or a duplicate id pauses the binding with `last_error` and a hint. Run order is fixed: pull → resolve → scan → enqueue → push.
G. First link. Linking an existing remote issue proposes the initial differences instead of pushing; only an entity the engine itself creates pushes all local-owned fields.
H. Rate: Retry-After honored, a budget per API key (not per binding). The laptop lock/epoch is dropped for v1 (one runner per binding; BEGIN IMMEDIATE suffices).
```

### 9.7 blind-council verbatim (one question, revision 2 pasted, "Harness X" snapshot without plans, research notes or agent files)

Flash ran through `opencode run -m opencode/deepseek-v4.1-flash-free` because `flash-seat.sh` sends text only and this question needs the code; its tool transcript (220 KB) is omitted, its final answer is below. Sol's transcript is omitted the same way. Absolute snapshot paths were stripped.

#### Claude Opus 5.5 (`claude -p`, Read/Grep/Glob)

```text
OUGABOUGA

**SHOWCASE**

**Verdict: 6/10. Confidence about 70%.** The core design is sound: field ownership, a stored base, intents frozen at enqueue, client UUIDs. It does not fit this codebase yet. Its first consumer can't run on one of its two runtimes, and the backlog migration covers maybe a third of what `sync.ts` does.

**A. What breaks**

1. ✓ **Table name clash.** Every plugin in a profile shares one database (`packages/storage/README.md`), and migrations are recorded per plugin (`packages/storage/src/index.ts:31-56`). If workstream and backlog each run `CREATE TABLE sync_link`, the second migration fails at boot. The engine has to own its schema under one plugin id, for example `migrate({ plugin: 'sync' })`.
2. ✓ **Workstream can't run in a Durable Object.** It reads files by spawning `jj` and through the filesystem (`plugins/workstream/src/repo.ts:20-45`). The worker profile only serves threads and takes SQL-only plugins (`deploy/src/worker-app.ts:18-25,58-62`). So there is no local reader at the edge, and the "edge actor is the writer" part has nothing to write for this consumer.
3. ✓ **The "immutable ids" assumption is false today.** `WorkItem.id` can be null (`plugins/workstream/src/markdown.ts:39`), and its comment points to a `workstream.ids` operation that does not exist anywhere else in the code. Checklist lines without `^id` are valid.
4. ✓ **A ticked box doesn't mean done.** Done comes from commit trailers; a ticked box with no trailer counts only as "claimed" (`plugins/workstream/README.md`, Evidence). Reading state from the parsed file alone gives the wrong status. The reader has to go through the recap logic.
5. ⚠ **"Unchanged ref produces nothing" breaks level-triggering.** Accepting or rejecting a proposal moves `base` while the ref stays the same, so new intents are needed but none are produced. The skip key should be (ref, base generation).
6. ✓ **Linear's version is the whole issue's `updatedAt`** (`plugins/backlog/src/trackers/linear.ts:65`). Comments, labels and our own pushes all bump it. Using it as the expected version for a single-field patch causes mismatches on unrelated edits, which turn into spurious proposals. Because the proposal key includes `remote_version`, each bump also adds another row for the same field. Compare field values against base, and keep one open proposal per (binding, remote_id, field).
7. ✓ **The DO has a single alarm, already owned by `AlarmScheduler`** (`deploy/src/alarm-scheduler.ts`). A failed delivery stays claimed and is never retried (`deploy/src/worker.ts:95`). The engine must schedule through that scheduler and re-arm from its own `next_at`, never by calling `setAlarm` directly.
8. ✓ **It bypasses the operation model.** Backlog's fetch and push go through kernel operations (`plugins/backlog/src/sync.ts:66,117`; `contracts.ts:625-648`), so guards, approvals and observers see every external write. A "domain-free library plus raw adapter" loses that, which goes against PRINCIPLES axiom 2 and "Every side effect is accountable". Status, accept and reject also need to be operations, or the CLI, web UI and MCP won't get them.

**B. What's missing or already built elsewhere**

1. ✓ **Rebuilt plumbing.** The runs journal already fences writes with a claim epoch and has leases (`plugins/runs/src/journal.ts:243-245`, migration `003-lease`). Drop already has an outbox (`plugins/drop/src/outbox.ts`). PRINCIPLES Engineering 10 asks for a written reason before building a second copy.
2. ✓ **v1 doesn't cover the backlog loop.** Backlog's push is mostly comments (`sync.ts:79-90`), which v1 defers. Its pull also imports new issues, adds `depends-on` links and auto-starts runs, and it flags missing issues (`sync.ts:117-216`). Shadow-running against the old loop proves little until comments and inventory exist. Backlog's `attention: 'tracker'` flag is already a proposal UI; reuse it.
3. ✓ **Existing bug: no pagination.** Linear fetch is `first: 250` with no pagination and no cursor (`linear.ts:50`). On a team with more than 250 matching issues, items past that cutoff get flagged "missing" (`sync.ts:191-207`). The proposed pull cursor has nothing to build on today.
4. ⚠ **Nobody owns a binding across installations.** The lock row fences one SQLite file. A laptop and a worker both syncing the same Linear team would both write.
5. ⚠ **Edits that already agree.** When local and remote changed a field to the same value, base should advance quietly. Rule 2 as written turns that into a proposal.
6. ✓ **Linear supports client ids.** Both `IssueCreateInput.id` and `CommentCreateInput.id` take a client UUID (`test/fixtures/linear-schema.graphql:14826,3005`). The marker plus read-back fallback is over-built for v1.

**C. What's over-built for v1**

1. Edge actor support, the per-binding rate budget, and carrying `intent_version`, `expected_base_json` and `expected_remote_version` together. Linear has no If-Match, so every v1 push takes the documented read-then-write race anyway.

**Five most valuable changes**

1. **Ship the engine as `plugins/sync`, not a library package.** It owns its migrations once; adapters are kernel operations; `sync.run`, `sync.status`, `sync.proposal.accept` and `sync.proposal.reject` are operations. Touches a new `plugins/sync`, `plugins/backlog/src/contracts.ts` (generalize `backlogTrackerPush`/`backlogTrackerFetch`) and `plugins/backlog/src/plugin.ts`.
2. **Make ids mandatory for synced items.** Add `workstream.ids` and have the check reject items without an id under synced roots. Use the recap as the local reader. Touches `plugins/workstream/src/markdown.ts`, `check.ts`, `contracts.ts` and `recap.ts`.
3. **Detect conflicts by field value, not version.** Treat the version only as a hint, keep one open proposal per field, and key scans on (ref, base generation). Touches the new engine's diff module and the `sync_proposal` schema.
4. **Fix the Linear adapter before building on it.** Paginate with an `updatedAt` filter, request `issue { updatedAt }` back from mutations so our own echo is recognized, and send a client id on create. Touches `plugins/backlog/src/trackers/linear.ts` and `test/linear-schema.test.ts`.
5. **Reuse fencing and timers that already exist.** Use the runs journal's epoch and lease and the `AlarmScheduler` wakes; drop the edge actor for workstream in v1. Touches `plugins/runs/src/journal.ts` (extract the fence), `deploy/src/alarm-scheduler.ts` and `deploy/src/worker-app.ts`.

Not checked (read-only, nothing run): whether the hosted profile can resolve `secret:` references, and how Linear signals rate limits (Retry-After or GraphQL error codes).
```

#### GPT 6.2 Sol (`codex exec -s read-only`)

```text
OUGABOUGA **5/10 for revision 2. High confidence in the source findings.** Pure reconciliation plus a durable outbox fits Harness X. Start with an opt-in Node pilot. Gate production writes on conflict recovery and writer ownership. Runtime behavior and live Linear guarantees remain unverified.

## SHOWCASE

1. ⚠ **The reconcile rules can send stale edits.** A local field goes A → B → A before B sends. The final diff is empty and B stays queued. An unchanged commit can skip the Markdown read, but remote pulls, proposal decisions and recovery still need to run. An unrelated tracker-owned edit can also bump `updatedAt` and turn a valid push into a bogus proposal.

2. ✓ **SQLite fits.** Both hosts supply Effect `SqlClient`. Reuse `migrate` and `transaction` on the host database. Give shared tables one migration owner, consumer-scoped binding keys, unique links and a due-work index. Commit mirror writes with base and cursor. Keep repo reads and HTTP outside SQL transactions. Node’s default WAL/NORMAL can lose a committed `sending` row on power loss. [Storage contract](<packages/storage/src/index.ts:13>), [Node SQLite](<packages/storage/src/platform-sqlite.ts:6>), [DO SQLite](<plugins/storage-sqlite/src/durable-object.ts:4>)

3. ⚠ **Edge storage works on paper. Edge sync needs wiring.** Workstream shells out to `jj` and reads local files. The deployed Worker serves threads, and its plugin hook expects SQL-only setup. Its alarm has no deployed consumer and leaves failed wakes claimed. A one-shot CLI exits, and kernel reload can retain the old generation. An epoch protects SQL commits while an old HTTP request can still land. [Repo reader](<plugins/workstream/src/repo.ts:20>), [Worker profile](<deploy/src/worker-app.ts:18>), [Alarm delivery](<deploy/src/worker.ts:66>), [Generation lifecycle](<packages/kernel/src/kernel.ts:460>)

4. ⚠ **Linear needs a richer adapter.** Today it reads one page of up to 250, keys by mutable issue identifier, returns update success only and drops retry metadata. The checked-in schema supports client UUID creates and returned issue values. Update takes an ID and patch, so `updatedAt` preflight leaves a lost-update race. Even direct lookup conflates inaccessible and absent issues. [Linear adapter](<plugins/backlog/src/trackers/linear.ts:31>), [Create schema](<plugins/backlog/test/fixtures/linear-schema.graphql:14824>), [Update schema](<plugins/backlog/test/fixtures/linear-schema.graphql:21755>), [Lookup schema](<plugins/backlog/test/fixtures/linear-schema.graphql:34111>)

5. ⚠ **Backlog migration changes behavior.** Its kernel seams fetch whole sources and push state or comments. The loop imports issues, mirrors text and comments, adds dependencies, flags tracker status changes and can auto-start runs. A read-only local adapter cannot preserve board revisions, activity and watcher notifications. `ExternalRef` holds state, version and sync time, so first-link pushes can overwrite differences whose history is unknown. [Tracker contracts](<plugins/backlog/src/contracts.ts:625>), [Sync loop](<plugins/backlog/src/sync.ts:118>), [Board commit](<plugins/backlog/src/service.ts:235>)

### Five most valuable changes

1. **Fix transitions first.** Supersede stale intents, re-diff version mismatches field by field, and converge equal edits. Pin one commit SHA, validate IDs, version proposal decisions, and advance accepted Markdown fields after the patch lands. `packages/sync/src/reconcile.ts`, `plugins/workstream/src/{repo,check,plugin}.ts`.
2. **Make sends recoverable.** Reuse the journal’s lease/epoch pattern. Persist the create UUID before sending, read back ambiguous creates and updates, and pause later writes to that issue. Defer marker fallback and a generic dependency graph. `packages/sync/src/store.ts`, [runs journal](<plugins/runs/src/journal.ts:350>).
3. **Give each binding one host.** Use the long-lived Node runtime. At edge, supply a portable snapshot reader and recoverable alarm rearming. Route sync, status and resolution through scoped, attributed kernel operations with server-side secret resolution. `plugins/workstream/src/{contracts,plugin}.ts`, `packages/runtime/src/profiles.ts`, `deploy/src/{worker,worker-app,alarm-scheduler}.ts`.
4. **Share the Linear client.** Use UUIDs, bounded overlapping windows with page cursors, and a credential-wide retry budget. Commit the watermark after the last page. Require positive deletion evidence. `plugins/backlog/src/trackers/linear.ts`, `plugins/backlog/test/fake-linear.ts`.
5. **Cut over Linear sources individually.** Seed existing links from board and remote snapshots, compare planned effects in read-only shadow mode, then drain the old writer. Preserve board policies through a transactional apply hook with post-commit notifications. `plugins/backlog/src/{sync,store,service,plugin}.ts`.
```

#### DeepSeek 4.1 Flash (`opencode run`, free tier: the OpenCode Go key has no file tools)

````text
OUGABOUGA

SHOWCASE

1. **Score: 4/10. Confidence: high** (read storage, kernel, DO host, backlog sync, workstream, triggers, runs; ran nothing).

2. ✓ **Core shape is right.** A stored base + frozen intents + proposals is exactly what the current loop lacks: `plugins/backlog/src/sync.ts` decides conflicts from `item.updatedAt > external.syncedAt` and a whole-item `attention` flag, so it cannot tell which field moved.

3. ✗ **Storage does not fit a package.** Migrations are plugin-owned: `migrate({ plugin, migrations })` keyed in `_migrations` (`packages/storage/src/index.ts`, README). A `sync` *package* has no ledger identity. Two consumers each declare the same tables → second `CREATE TABLE` either fails or silently owns nothing; no shared schema namespace exists. The consumer must own tables, which kills "domain-free engine owns the tables".

4. ✗ **The epoch lock does not fence commits.** A lock row read then write cannot stop another process's writer that ignores it; SQLite's write lock is the fence, and `runs` already ships a cross-process lease with `StaleEpoch` (`plugins/runs/README.md`: lease/heartbeat, `StaleEpoch`). Reuse or drop it; do not invent a third one.

5. ✗ **The DO half breaks.** The only DO kernel profile is threads-only with "SQL-only built-ins" (`deploy/src/worker-app.ts`), no filesystem, no jj. The DO has **one alarm**, armed by `AlarmScheduler` for the earliest wake (`deploy/src/alarm-scheduler.ts`); a sync `next_at` calling `setAlarm` steals it and drops wakes. Also `"scanned ref and intents commit together"` is impossible: git/jj is not in the SQL transaction. Scan, open txn, re-check ref, else abort.

6. ✗ **Workstream cannot be first consumer.** Its local state is not markdown-at-a-ref: done-ness comes from `Work-Done` trailers over history (`src/recap.ts`, `src/repo.ts` uses `jj log`/`file show`). Item ids are optional (`markdown.ts:39`, "Null until `workstream.ids` assigns one" — that operation does not exist). `repo.ts` is read-only, so "apply locally" and "accepted proposal" have no writer; a SQLite mirror would have no reader in recap/check/board. Checklist items are also a bad Linear-issue grain.

7. ✗ **Backlog migration regresses.** `TrackerChange` is only `Comment | SetState` (`contracts.ts:636`); no create. Comments are deferred in v1, yet the loop pushes them today. Worst: Linear's update returns `success` only (`trackers/linear.ts:39`), so "the remote version our push returned" does not exist → the echo looks like a remote edit. Required:
```diff
- mutation Update($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }
+ mutation Update($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success issue { updatedAt } } }
```
⚠ Not verified against Linear's payload; the design must specify re-read otherwise.

8. ✗ **Kernel model unaddressed.** No operations named (`sync.status`, `proposals.accept/reject`, `sync.run`) → violates "everything is an operation"; proposals need an operations/UI surface that workstream and backlog do not have. No actor/participant column on `sync_outbox` → "every side effect is accountable" fails. No events, no trigger wiring.

9. ✗ **Per-binding rate budget is the wrong key.** Linear limits are per API key, not per binding; two sources on one `secret:LINEAR` overspend. A shared limiter keyed by credential is needed.

**Over-built for v1:** `depends_on`, `intent_version`, epoch fencing, Retry-After/per-binding budget, per-field proposal table with batching deferred, fixture adapter, remote-version-unique proposals — before one consumer and one remote write is proven. **Missing:** id-less item/rename handling (git move = delete+create), create uncertainty without an API id, proposal accept→push sequencing, outbox/proposal growth bounds, untrusted remote text flowing into agent context (injection), and read-only shadow mode (two writers pushing is a duplicate-comment bug).

FEEDBACK NEEDED

1. Is a DO sync consumer actually in v1? If not, drop the edge claim and test the SQLite process only.
2. Which is the first consumer — workstream (needs id enforcement + a file writer/overlay store) or backlog (already has `external.version`, a fake Linear, and sync tests)? The design chose the weaker one.

**5 most valuable changes**

1. Split: `packages/sync` = pure diff/adapter types; `plugins/sync` = tables + operations + migrations. Files: `packages/storage/src/index.ts`, new `plugins/sync/src/plugin.ts`, `store.ts`.
2. Replace `next_at`/scheduler with `triggers` (`timer`, `vcs.ref`, rate limit, history) invoking one `sync.run` operation; keep a claim row per binding. Files: `plugins/triggers/src/plugin.ts`, new `plugins/sync/src/plugin.ts`.
3. Reuse `runs` activities for push (idempotency key, retry, crash replay) instead of a parallel outbox state machine. Files: `plugins/runs/README.md` contract, `plugins/sync/src/outbox.ts`.
4. Adapter capabilities + version-on-write; extend Linear with `updatedAt` and issue create. Files: `plugins/backlog/src/trackers/linear.ts`, `plugins/backlog/src/contracts.ts`.
5. Make backlog first: map title/body→remote, status→local, proposals onto existing `attention` UI; require workstream ids before linking. Files: `plugins/backlog/src/sync.ts`, `plugins/workstream/src/markdown.ts`, `check.ts`, `repo.ts`.
````

#### Mistral Vibe (`--enabled-tools read_file`)

```text
Read `README.md`, `PRINCIPLES.md`, then the storage, kernel, backlog, workstream, runs, triggers and deploy code. Verdict first.

## Verdict: 5/10 — right instincts, wrong container for this repo. Confidence: high on the code, lower on Linear's real API surface.

**What genuinely fits.** Level-triggered reconcile at an immutable revision is a real improvement on what exists: `plugins/backlog/src/sync.ts` detects "changed here" with `item.updatedAt > external.syncedAt` and "changed there" with `version !== external.version`, so it cannot tell *which field* moved, and `plugins/backlog/src/service.ts` `reorder` deliberately keeps `updatedAt` — a stance the design would have to preserve explicitly. Frozen patches, persisted `sending`, no exactly-once claim, and per-field ownership are all correct for a codebase that already refuses to over-claim (`plugins/triggers/README.md` "At-least-once with dedup"). Tables in the consumer's DB via `migrate({ plugin, migrations })` (`packages/storage/src/index.ts`) fit exactly. So does "read-only HTTP outside the transaction": DO transactions must run in the event context (`deploy/src/worker.ts`).

**What breaks.**

1. **Workstream cannot be the edge writer, or a writer at all.** `plugins/workstream/src/plugin.ts` calls `Effect.context<ChildProcessSpawner | FileSystem | Path>()` in setup. The edge profile loads only `Plugin<SqlClient.SqlClient>` and serves a threads allow-list (`deploy/src/worker-app.ts`). Workstream cannot even instantiate there. Its local state is a jj working copy via child processes (`plugins/workstream/src/repo.ts`), not "Markdown at a git ref". "The edge actor is the writer there" names no consumer that exists.
2. **Stable ids do not exist.** `WorkItem.id` is `Schema.NullOr(WorkId)` (`markdown.ts`), and `WorkstreamCheck.run` (`check.ts`) errors on duplicates and dangling refs but never on a *missing* item id. `sync_link.local_id` has nothing to key on. The comment in `markdown.ts` promises a `workstream.ids` operation that is not in `operations`.
3. **`scanned_ref` must be a resolved commit.** `WorkstreamRepo.filesAt` takes a revset (`trunk()`); "an unchanged ref produces nothing" is false against a moving revset. Resolve via `commitOf` first.
4. **No mirror exists.** "Apply remote-owned fields to the mirror only" needs a table workstream does not have (`plugins/workstream/src/store.ts` holds one link table). That is a new store, not an adapter.
5. **Backlog loses `importNew`.** The engine reconciles entities present on both sides; `sync_link` requires a `local_id`. `importIssue` (`sync.ts`) creates local items from remote issues — that direction has no slot.
6. **Two ownership values are not enough.** `Item` has 17 fields (`plugins/backlog/src/contracts.ts`); `claim`, `links`, `attention`, `rank`, `revision`, `budgetMicros`, `createdBy/At` must be *neither* pushed nor pulled. With `local | remote` only, every claim and attention clear enqueues a push.

**What is missing.** A pull cursor the adapters can honour: `linearIssuesQuery` fetches `first: 250` with no `after`, no `pageInfo`, no `updatedAt` filter, and `push` has no version precondition at all (`trackers/linear.ts`). Also missing: `Retry-After` handling (a 429 today is `fail('retry later')`), intent coalescing across runs, and operations for proposals — a library with no `sync.proposal.*` makes open proposals invisible state, against "no hidden authoritative state" (`PRINCIPLES.md`).

**What is over-built.** Three in-tree mechanisms already do this. `plugins/runs` owns journaling, per-attempt retry, `awaitTimer`, cross-process lease + `StaleEpoch`, `runs.recover` — that *is* your outbox, `next_at` and epoch fence. `integration-queue` arbitrates one writer with a PK claim row plus `flock` and documents why a PID is never trusted; your epoch is a third convention. `triggers` owns scheduling, dedup under a partial unique index on `firing`, rate limits, cursors and history — and already has a `vcs.ref` source. Your `sync_proposal` UNIQUE on `(binding, remote_id, field, remote_version)` does not protect open proposals: a newer `remote_version` opens a second row. Copy triggers' partial index (`WHERE state = 'open'`).

**Also:** an Effect library over SQL is invisible to the kernel — no `explain`, no `admit` guards, no config, no scope, no CLI/MCP/web channel. The house style for exactly this problem is `seam: true` + `matchKey` (`backlogTrackerFetch`).

## Five most valuable changes

1. Ship it as operations (`sync.reconcile`, `sync.proposal.list/accept/reject`, `sync.adapter` as a `seam` with `matchKey`) — `packages/kernel/src/contracts.ts`, new `plugins/sync/src/contracts.ts`.
2. Delete the outbox/`next_at`/epoch in favour of `runKind` + `activity(retry)` + the existing lease — `plugins/runs/src/*`, `plugins/sync/src/outbox.ts`.
3. Make a binding's writer a PK claim row, not an epoch — `plugins/sync/src/store.ts`, modelled on `integration_batches`.
4. Give workstream ids and a mirror first: a `workstream.ids` operation plus a required-id check — `plugins/workstream/src/{markdown,check,plugin,store}.ts`.
5. Add a third ownership value (`ignored`) and a remote→local create intent, or backlog cannot migrate — `plugins/sync/src/ownership.ts`, `plugins/backlog/src/sync.ts`.
```

### 9.8 Blind claims checked on the tree (revision 271abe02, 2026-12-07)

| #   | Claim (seats)                                                                                             | Verdict      | Evidence                                                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Engine tables declared by a shared package clash when two plugins migrate them in one database (all four) | ✓            | `migrate` keys the ledger by plugin (`packages/storage/src/index.ts:28-50`); two plugins running `CREATE TABLE sync_link` collide. Fix: the package exports a migration factory with a consumer table prefix, run inside the consumer's own `migrate` |
| 2   | `workstream.ids` does not exist; item ids are optional (Opus, Vibe, Flash)                                | ✓            | `markdown.ts:39-40` (`NullOr(WorkId)`, comment names the missing op); `grep workstream.ids` finds only that comment                                                                                                                                   |
| 3   | Done-ness comes from `Work-Done` trailers, not ticked boxes (Opus, Flash)                                 | ✓            | `recap.ts` `stateOf` and `plugins/workstream/README.md`; a projection must read the recap, not the parsed file                                                                                                                                        |
| 4   | The Worker profile serves threads only; workstream (jj, FileSystem) cannot load there (all four)          | ✓            | `deploy/src/worker-app.ts:16-21` allow-list; `repo.ts` spawns `jj`. The engine core can stay SqlClient-only; workstream as a consumer is Node-only                                                                                                    |
| 5   | The DO has one alarm owned by `AlarmScheduler`; an engine must not call `setAlarm` (Opus, Flash)          | ✓            | `deploy/src/alarm-scheduler.ts:34,74,86`                                                                                                                                                                                                              |
| 6   | `runs` already has a claim epoch and lease (all four)                                                     | ✓            | `plugins/runs/src/journal.ts:25,36,76-77` (`epoch`, `003-lease`, `owner`, `lease_until`)                                                                                                                                                              |
| 7   | Linear adapter: no pagination, update returns `success` only, mutable identifier keys (all four)          | ✓            | `plugins/backlog/src/trackers/linear.ts:39,49,57`                                                                                                                                                                                                     |
| 8   | Linear creates accept a client UUID (Opus, Sol)                                                           | ✓            | Linear `schema.graphql` `IssueCreateInput.id`, `CommentCreateInput.id` ("The identifier in UUID v4 format"), checked against [linear/linear schema](https://raw.githubusercontent.com/linear/linear/master/packages/sdk/src/schema.graphql)           |
| 9   | Linear has no conditional update (Opus round 2/3, Sol)                                                    | ✓            | `issueUpdate(id, input)` only; no `ifMatch`/expected-version field in the schema. `IssueHistory` keeps `fromTitle/toTitle`, `fromStateId/toStateId`, actor, `createdAt`                                                                               |
| 10  | The backlog push contract has no create; comments are most of its push (Flash, Opus)                      | ✓            | `TrackerChange = Comment \| SetState` (`plugins/backlog/src/contracts.ts:636-639`)                                                                                                                                                                    |
| 11  | Tracker seams use `seam: true` + `matchKey` (Vibe)                                                        | ✓            | `plugins/backlog/src/contracts.ts:629-652`                                                                                                                                                                                                            |
| 12  | A domain-free library bypasses guards, approvals, observers (all four)                                    | ✓ as a risk  | Only if the engine calls adapters directly; the fix is that the run, the adapter calls and proposal decisions are operations                                                                                                                          |
| 13  | `triggers` owns timers, `vcs.ref`, dedup under a partial unique index (Vibe, Flash)                       | ⚠ partly     | `vcs.ref` appears in `plugins/triggers/src/sources/commands.ts`; the partial-index claim was not traced                                                                                                                                               |
| 14  | Node WAL/NORMAL can lose a committed `sending` row on power loss (Sol)                                    | ⚠ not traced | `packages/storage/src/platform-sqlite.ts` sets pragmas; durability of `synchronous` not checked here                                                                                                                                                  |

Nothing was discarded as a snapshot artefact: every seat respected the "no plans folder" note.

### 9.9 Outcome: the verdict holds, its container changes

| Seat               | Rephrased r1      | Council r1 (rev 1) | Council r2 (rev 2) | Council r3 (rev 3)           | Blind (rev 2 vs the code) |
| ------------------ | ----------------- | ------------------ | ------------------ | ---------------------------- | ------------------------- |
| Claude Opus 5.5    | write a small one | 6.5                | 7.5                | 8                            | 6 (≈70 %)                 |
| GPT 6.2 Sol        | write a small one | 7                  | 7                  | 8 ("hold automatic updates") | 5 (high)                  |
| DeepSeek 4.1 Flash | write a small one | 6                  | 7                  | 8                            | 4 (high)                  |
| Mistral Vibe       | write a small one | 6.5                | 7.5                | 8.5                          | 5 (high)                  |
| **Median**         | —                 | **6.5**            | **7.25**           | **8**                        | **5**                     |

1. **Holds, unanimously, from every angle:** build our own small engine; adopt none. The neutral round, three council
   rounds, the stars and the blind read agree: every engine syncs a backend its user owns.
2. **Design (council, round 3): 8/10.** The rules that got there: level-triggered three-way reconcile from a resolved
   commit; field-scoped conflict check at dispatch; patch and expected base frozen at enqueue; one unsent intent per
   entity, superseded by newer scans; one open proposal per field, updated in place; two-phase accept; per-field
   normalizers; Linear creates with a client UUID; `IssueHistory` read after each write to catch the write-window race.
3. **Fit to this codebase (blind): 5/10.** What changes, all verified in §9.8:
   1. Not a library that runs itself. `packages/sync` holds only the pure parts (three-way reconcile, the intent and
      proposal state machine, the table migrations as a factory taking the consumer's prefix, the adapter port types,
      an in-memory fixture). The run, every adapter call and every proposal decision are **kernel operations** of the
      consumer (`workstream.sync`, later `*.proposals` / `accept` / `reject`), so guards, approvals, observers, the CLI,
      MCP and web see them. The adapter is a `seam: true` operation with `matchKey: backend.kind` (backlog's pattern).
   2. No scheduler or lease of its own. Timers come from `triggers` (and the DO's `AlarmScheduler` wakes when a DO
      consumer exists); the writer claim reuses the lease pattern of `runs`/`integration-queue` (a claim row with owner
      and `lease_until`), not a third convention.
   3. Workstream as first consumer is Node-only (it reads jj), and needs two things first: mandatory ids on synced
      items (`workstream.ids` + a `missing-id` check), and status from the recap (trailers), not from checkboxes.
   4. The Linear adapter (B5) must page with an `updatedAt` window, return `issue { id updatedAt … }` from mutations
      and create with a client UUID; today's backlog client does none of the three.
   5. Backlog migration needs a third ownership value (`ignored`), remote→local create (import) and comments; it comes
      after v1, shadow-run against the old loop.
4. **Open for the owner** (Sol, rounds 2–3): Linear has no compare-and-set, so an automatic update of an existing issue
   keeps a read-then-write race that history only detects. Either v1 ships automatic updates with the history check
   (Opus, Flash, Vibe), or automatic updates of existing issues wait for a tracker with compare-and-set and v1 only
   creates, pulls and proposes (Sol).
5. **Disagreement recorded:** Flash and Vibe (blind) would run sends as `runs` activities instead of an outbox; Opus and
   Sol would reuse only the lease. The intent table stays (it is also the review and status data); sends reuse the
   lease pattern; a move onto `runs` activities is S3's question.

### 9.10 Unverified

1. No seat's claim about Linear's rate-limit signalling (Retry-After or GraphQL error codes) was checked.
2. `IssueHistory` is read from the schema, not exercised: its lag after a write and its paging were not measured.
3. Claims 13–14 of §9.8.

### 9.11 Blind round 2 verbatim (revision 4: the changed container, required ids, status from trailers)

Same seats, same "Harness X" snapshot (refreshed, still without plans, research notes or agent files), one question naming the triggers, runs and backlog code. Revision 4 as pasted:

```text
Proposed design, revision 4 (after a council and a first outside read). A small in-house sync engine for anything with a local and a remote state; the first consumer mirrors the "workstream" work files to Linear.

Container
1. `packages/sync` holds only pure, runtime-free parts written against Effect `SqlClient`: the three-way reconcile, the intent and proposal state machine, the table migrations as a factory taking the consumer's table prefix (the consumer runs them inside its own `migrate({ plugin, migrations })`, so two consumers never share a table), the adapter port types, and an in-memory fixture adapter for tests. It schedules nothing, holds no lease, calls no adapter by itself.
2. The consumer plugin owns the run: `workstream.sync` (mutation, dry-run by default) is a kernel operation; each backend is a `seam: true` operation selected by `matchKey: backend.kind` (the pattern the existing tracker seams use), so guards, approvals and observers see every remote write and the CLI/MCP/web get every action. Proposal list/accept/reject and status are operations too (later slices). Timers come from the existing triggers plugin (a timer or a vcs ref source invoking the operation); a Durable Object consumer, when one exists, wakes through the existing `AlarmScheduler`, never `setAlarm`. The writer claim per binding reuses the existing lease pattern (claim row with owner and `lease_until`), not a new one.
3. The workstream consumer runs on Node only (it reads the repository with jj). Before it links a node to a tracker: every linked node and checklist item must carry an id (`workstream.ids` assigns missing ids; the check reports a linked node without one), and an item's status comes from the recap computed from landed trailers (Work-Done / Work-Revert), never from the checkbox.

Rules (unchanged from the council's revision 3)
4. Level-triggered three-way reconcile per entity and field, against a resolved commit (not a moving revset): local ≠ base on a local-owned field → push intent; remote ≠ base on a remote-owned field → apply to the mirror; remote ≠ base on a local-owned field → proposal; both sides equal → base advances silently; first link of an existing remote issue records differences and proposes nothing automatically until promoted. Ownership is `local | remote | ignored` per field, explicit. Normalizers per field only rewrite representation (whitespace, rendering, id ↔ name), never merge distinct values, and are versioned; a version change rebuilds base without pushing.
5. Tables (consumer prefix): `<p>_sync_link(binding, local_id, remote_id UNIQUE per binding, remote_version, base_json)`, `<p>_sync_outbox(id, binding, local_id, op, patch_json, expected_base_json, state, attempts, next_at, last_error, remote_result, actor)`, `<p>_sync_proposal(binding, local_id, field, from_json, to_json, remote_version, state, generation)` with one open proposal per (binding, local_id, field), `<p>_sync_state(binding, scanned_commit, cursor, last_error, last_run_at)`.
6. Intents: patch and expected base frozen at enqueue; one unsent intent per entity, replaced by newer scans, cancelled when local returns to base; `sending` persisted before HTTP; orphaned `sending` → `uncertain`, which pauses the entity until an operator action (retry, mark done, abandon) recorded with the actor. At dispatch the adapter reads the entity and compares only the patched fields with the expected base; a mismatch becomes a proposal. Creates carry a client UUID (Linear accepts one) so an uncertain create is resolved by fetching it. Our own write's returned values become base (echo suppression).
7. Proposals: updated in place, superseded when either side changes; accept is two-phase (a proposed change to the work files; base advances when a scanned commit contains it); reject enqueues a push of the local value.
8. Pull pages with a cursor and an overlapping window; page effects and cursor commit together; no inferred deletes (a remote delete is a proposal; a node removed locally archives, never deletes).
9. Linear has no compare-and-set: after each write the adapter reads issue history for the write window and raises a proposal for any foreign change to a field it wrote. Exactly-once is never claimed.
```

#### Claude Opus 5.5 (`claude -p`, Read/Grep/Glob)

```text
OUGABOUGA

## SHOWCASE

**Verdict: 6/10 (fairly confident, ~0.7).** The design fits Node plus the kernel well. It does not fit the backlog migration it promises, and it hasn't sized the Durable Object (DO) path. Several pieces it says it reuses either don't exist or are weaker than it assumes.

**A. Fits (checked in code)**
1. ✓ The storage layer fits. `migrate({plugin, migrations})` keys its ledger per plugin (`packages/storage/src/index.ts:28-51`), so prefixed tables per consumer work. The DO client runs real transactions (`plugins/storage-sqlite/src/durable-object.ts:8`). One trap: migration ids are permanent (`index.ts:8`), so the factory must never renumber.
2. ✓ The seam plus `matchKey` pattern is real (`plugins/backlog/src/contracts.ts:625-653`, `packages/kernel/src/kernel.ts:475`).
3. ✓ The triggers have both pieces: a `timer` source (`plugins/triggers/src/sources/time.ts:54`) and a `vcs.ref` source (`sources/commands.ts:98`), plus rate limiting and dedup (`pipeline.ts:297-328`).
4. ✓ Per-field ownership matches backlog's current rule: the tracker owns the text, the board owns the status (`plugins/backlog/src/sync.ts:46-50`).

**B. Breaks or missing**
1. ✓ **Backlog won't migrate onto this model.** Backlog's local side is SQL rows with `updatedAt > syncedAt`, not a commit you can scan (`service.ts:244`). The tracker link lives inside the item JSON with its own unique index (`store.ts:16-23`), so a `backlog_sync_link` table would be a second source of truth (PRINCIPLES "State is explicit"). Backlog also does things the field model doesn't cover:
   1. Comments that are only ever appended (`sync.ts:83-90, 220-238`).
   2. Importing remote issues as new local items (`sync.ts:127-131`).
   3. Turning `blockedBy` into links (`sync.ts:142-182`).
   4. `autoStart` (`sync.ts:201`).

   The engine needs an opaque local version token and collection semantics, or the design should drop the migration promise.
2. ✓ **The tracker seams are too narrow.** `fetch` pulls every issue in one shot, `first: 250` with no pagination (`trackers/linear.ts:49`). `push` only handles `Comment` and `SetState` (`contracts.ts:636-639`). The design needs read-one, patch-fields, create-with-client-id, page-by-cursor and history-window. The Linear GraphQL client sits inside backlog, so workstream would copy it, which breaks "One concern, one system". Pull the adapters out first.
3. ✓ **Workstream prerequisites don't exist.**
   1. There is no `workstream.ids` operation: the list in `contracts.ts:148` has six ops, though `markdown.ts:39` already mentions it.
   2. The check has no "linked node without id" rule (`contracts.ts:59`).
   3. `recap` needs a `from`..`to` window and rescans every trailer on every call (`repo.ts:104-116`). The sync needs "item state at commit X" instead.
   4. The plugin is read-only (`--ignore-working-copy`, `repo.ts:25`). Accepting a proposal "as a change to the work files" needs a write path the codebase doesn't have.
   5. The "mirror" for Linear-owned fields has no table in rev 4.
4. ✓ **The lease is weaker than the one it claims to reuse.** The runs lease is fenced by an epoch: each claim bumps `epoch` and every renew or release checks it (`plugins/runs/src/journal.ts:357-378`, `StaleEpoch` in `run-scope.ts:50`). Rev 4 says only "owner + lease_until". Without the epoch, a stalled holder can still move `sending` after its lease expires.
5. ✓ **The DO path is speculative.** `AlarmScheduler` lives in `deploy/src/alarm-scheduler.ts`, which no plugin can import. It stores wakes in DO key-value storage tied to a `thread`. The worker profile loads only the threads plugin (`deploy/src/worker-app.ts:63`) and says it exposes no triggers yet (`worker.ts:28`). Cut DO from rev 4 (axiom 5: "never build for a use case nobody has").
6. ✓ **Unattended writes and approvals aren't designed.** A trigger fire runs as a service participant. Its `ApprovalRequired` is only turned into "skipped" at admit (`pipeline.ts:322`). A guarded seam write inside the action simply fails on every tick. Define the policy for scheduled `apply`.
7. ⚠ **Operator actions come in "later slices"** (rev 4 item 2), but `uncertain` pauses the entity until an operator acts. Slice 1 would leave entities stuck with no recovery, which breaks "every error says how to recover".
8. ⚠ **The outbox's `sending`/`uncertain` copies the runs activity journal** (`run-scope.ts:130-156`: idempotency key, started/commit, compensate). The coalesced per-entity intent justifies a separate table, but write that reason down (PRINCIPLES Engineering 10).

**C. Over-built for v1**
1. ⚠ Reading issue history after every write (item 9) doubles API calls against Linear's rate limits. The read-and-compare at dispatch (item 6) already narrows the race. Defer item 9 until a real foreign write shows up.
2. ⚠ Proposal `generation`, `remote_version` on each proposal, and normalizer versioning are a lot for one team mirroring plan files. Keep the per-field normalizers; version them later.
3. ⚠ An overlapping-window cursor: an `updatedAt` cursor plus idempotent apply is enough for a start.

**D. Five most valuable changes**
1. Move the Linear and GitHub adapters out of `plugins/backlog/src/trackers/*.ts` into a shared tracker-contracts package. Add seams for `read` / `patch` / `create(clientId)` / `page(cursor)` (`plugins/backlog/src/contracts.ts`).
2. Ship the workstream prerequisites before any sync: `workstream.ids`, a linked-without-id check rule, and a "state at commit" query (`plugins/workstream/src/contracts.ts`, `check.ts`, `recap.ts`, `repo.ts`).
3. Copy the epoch-fenced lease and check the epoch on every outbox transition (`plugins/runs/src/journal.ts:357-400` as the model; the new `packages/sync` state machine).
4. Make operator actions part of slice 1: list, retry, mark done and abandon for uncertain intents, and accept/reject for proposals. Also define approval for trigger-driven `apply` (`plugins/workstream/src/contracts.ts`, `plugin.ts`; `plugins/triggers/src/pipeline.ts`).
5. Drop the DO path and the backlog migration promise from rev 4. Rewrite the backlog plan around a version token plus collections, with the link kept in one place (`plugins/backlog/src/sync.ts`, `store.ts`).

Unverified: Linear's support for client UUIDs and issue history (from memory, not checked against its docs); whether CLI and `serve` really write to one SQLite file at the same time (which would make the lease necessary on Node).

## FEEDBACK NEEDED

1. Will backlog truly migrate, or only reuse the Linear adapters? The answer decides whether the engine needs collections and a version token.
```

#### GPT 6.2 Sol (`codex exec -s read-only`)

```text
OUGABOUGA

**SHOWCASE**

**6/10. High confidence in the code fit.** Approve a Node dry-run pilot. Hold unattended writes until projection, conflict handling and recovery are sound. Consumer-owned operations and migrations fit the project’s ownership and durability principles. [README.md](<README.md:10>) · [PRINCIPLES.md](<PRINCIPLES.md:29>)

1. ⚠ **Linear can lose edits.** A concurrent edit can land between the dispatch read and write. The vendored schema supports client UUIDs, but history has nullable actors and records description changes without either body. A post-write history check can discover an overwrite whose value is already lost. [Linear schema](<plugins/backlog/test/fixtures/linear-schema.graphql:15285>)
2. ✓ **Recap is a delta.** It omits unchanged items and derives `claimed` from checkbox changes. Using it as the inventory could archive live issues. `workstream.ids` is unimplemented, and the current check skips ID-less items. Accepting a status proposal needs a landed trailer. Editing Markdown alone leaves trailer-derived status unchanged. [recap.ts](<plugins/workstream/src/recap.ts:120>) · [check.ts](<plugins/workstream/src/check.ts:26>) · [contracts.ts](<plugins/workstream/src/contracts.ts:148>)
3. ✓ **SQLite fits. Owner and expiry are insufficient.** Both drivers support plugin migrations and short transactions. Runs adds heartbeat and epoch fencing. That fence protects one database from stale commits. Separate installations can still write the same issue, and an expired lease cannot recall HTTP already in flight. [storage/index.ts](<packages/storage/src/index.ts:13>) · [durable-object.ts](<plugins/storage-sqlite/src/durable-object.ts:4>) · [runs/journal.ts](<plugins/runs/src/journal.ts:349>)
4. ✓ **Wakeups need recovery.** Node timers need a running supervisor. `vcs.ref` checkpoints its first observation and misses remote-only edits and retry deadlines. The deployed DO has a threads-only profile and no wake consumer. Failed alarm deliveries stay claimed. [triggers-builtin.ts](<packages/runtime/src/triggers-builtin.ts:96>) · [commands.ts](<plugins/triggers/src/sources/commands.ts:341>) · [worker-app.ts](<deploy/src/worker-app.ts:18>) · [worker.ts](<deploy/src/worker.ts:66>)
5. ✓ **Seams fit dispatch.** Backlog uses one operation per verb with implementations keyed by provider. Kernel `Ask` returns `ApprovalRequired`, and observers are detached. Declare public actions separately through tool and transport exposure. Persist approval and audit state where dispatch happens. [backlog/contracts.ts](<plugins/backlog/src/contracts.ts:625>) · [kernel/plan.ts](<packages/kernel/src/plan.ts:294>) · [runtime/server.ts](<packages/runtime/src/server.ts:208>)
6. ✓ **Backlog migration changes behavior.** It pushes comments and board status before pulling, flags overlapping text edits, imports open issues, builds dependencies and can auto-start runs. It also flags absence from a filtered, single 250-issue page. The old reconcile poll is another writer to retire at cutover. [sync.ts](<plugins/backlog/src/sync.ts:51>) · [linear.ts](<plugins/backlog/src/trackers/linear.ts:48>) · [backlog/plugin.ts](<plugins/backlog/src/plugin.ts:160>)

**Verified** `rg` and source reads → findings above. **Unverified** live Linear behavior and runtime delivery.

**Five most valuable changes**

1. **Fence the writer.** One authoritative installation per binding. Add atomic claims, heartbeat, epochs and SQL uniqueness for active intents and proposals. Persist `sending` after admission, keep HTTP outside transactions and ship audited uncertain recovery with the first write. `plugins/workstream/src/{store,plugin,contracts}.ts`
2. **Project a complete, validated landed commit.** Require one resolved commit, add ID assignment, fold trailer state independently of recap, and stop archival on malformed input or ref rewinds. `plugins/workstream/src/{repo,recap,check,markdown,contracts}.ts`
3. **Make conflict decisions explicit.** Block divergent fields. Reject against the reviewed remote value, or the stale-base check will reopen the same proposal. Persist promotion, proposal generation and normalizer version. Keep description overwrites manual. `plugins/workstream/src/{reconcile,store,plugin}.ts`
4. **Build the actual Linear pull and retry path.** Use stable UUIDs, bounded overlapping pages, atomic cursor updates and explicit tombstones. Schedule recurring Node sweeps for remote changes and due retries. Dry-run leaves sync state untouched. `plugins/backlog/src/trackers/linear.ts`, `plugins/workstream/src/{store,plugin}.ts`
5. **Defer `packages/sync`, prefix factories, fixture adapters and DO wiring.** Prove the Node consumer first. Backfill existing mappings and preserve board policy when cutting over the old poll and manual sync together. `plugins/backlog/src/{sync,store,plugin}.ts`
```

#### DeepSeek 4.1 Flash (`opencode run`, free tier)

```text
OUGABOUGA. Read-only review. Terse.

**Verdict: 5/10, confidence high (0.8).** The container is well-aimed: `packages/sync` as pure Effect-`SqlClient` code matches `packages/storage/src/index.ts` (`migrate`, `transaction`), and per-backend `seam: true` + `matchKey` copies the proven `backlogTrackerPush` shape (`plugins/backlog/src/contracts.ts:633-661`). The consumer, not the library, owning the run is right. But the first consumer's "local state" is not a row, and the design assumes it is.

**What breaks**

1. **Local state is a jj working copy, not a table.** `plugins/workstream/src/repo.ts` is read-only (`jj file show`, `fs.readFileString`); `plugin.ts` only writes a SQLite link store (`store.ts`). There is no writer for work files, so "accept writes the work files", "assign missing ids", "mirror remote values locally" and "archive a removed node" have no implementation, no commit, and no store. Ids assigned in the working copy vanish on `jj squash`/`abandon`; `^id` is exactly the unstable anchor a `base_json` key cannot rely on.
2. **Status is a fold, not a field.** `plugins/workstream/src/recap.ts` + `trailers.ts` derive state from landed `Work-Done`/`Work-Revert`/`This reverts commit`, skipping `Work-Projection`. `§4`/`§6` say "read the entity and compare patched fields"; a per-field read cannot express an order-dependent fold, and "local ≠ base on status" only exists after a *landed* commit, not a working-copy edit. `§3` ("never the checkbox") and `§7` ("a proposed change to the work files") contradict each other: status is never in the files, so an accept must land a trailer. No design text says who commits.
3. **Schema is short four pieces.** No binding table (repo path, roots, Linear team, token), no per-field ownership table though `§4` makes ownership mandatory, no archive table though `§8` archives, no actor on `_sync_proposal` though `§6` records operator actors. Also no hierarchy mapping: workstream/phase/plan/item is four levels; Linear is project/issue/sub-issue and the existing adapter does not sync parents (`plugins/backlog/README.md` Open 5). Reparenting a plan has no CAS story.
4. **Page atomicity only covers local effects.** "Page effects and cursor commit together" is a SQLite transaction; the remote writes in that page are not. Creates carry a UUID, updates and comments do not, so a crash after three of ten writes re-runs the page and duplicates comments. Needs a per-item cursor or idempotency key on every write, not just creates.
5. **The lease precedent is stronger than copied.** `plugins/runs/src/journal.ts:346-380` is owner + `lease_until` **+ epoch fencing** (`WHERE epoch = …`); `claim` bumps the epoch precisely so a stale owner cannot write. `§2` copies "owner and `lease_until`" only — that reintroduces the double-push it means to prevent.
6. **Timers: two schedulers already exist.** `plugins/backlog/src/plugin.ts:167-178` runs its own `Effect.repeat(pollMinutes)` in setup — per process, no lease — beside `plugins/triggers`. Choosing triggers is right; the migration must delete `pollMinutes` or both engines run. Also a timer fires once for missed instants (`plugins/triggers/README.md`), so a sync longer than its interval silently coalesces.
7. **The Durable Object paragraph is fiction today.** `deploy/src/worker-app.ts` loads only `threads` and exposes six thread operations; no triggers. `deploy/src/alarm-scheduler.ts:77-85` itself says the timer source "takes these wakes once a profile exposes it", and `worker.ts:28-33` has no consumer by default. Workstream is Node-only. Cut this to one line.

**Over-built.** Two-phase proposal accept, versioned normalizers with base rebuild, per-field ownership for a five-field MVP, and an operator queue for `uncertain` updates — when `§9` already reads issue history, which resolves an uncertain *update* as well as an uncertain create. Also `id ↔ name` as a "representation-only" normalizer is unsafe: names are not representations of ids.

**Most valuable changes**

1. Split `§3`/`§7`: define the work-file write path as a jj commit operation (or drop proposals for status) — `plugins/workstream/src/plugin.ts`, `plugins/workstream/src/contracts.ts`, `plugins/workstream/src/repo.ts`.
2. Add binding + ownership + archive tables and proposal actor to the migration factory — `packages/sync` (new), consumer `migrate` in `plugins/workstream/src/plugin.ts`.
3. Copy the epoch-fenced lease verbatim, not `owner`/`lease_until` — `plugins/runs/src/journal.ts:346-380` → `packages/sync`.
4. Per-item cursor/idempotency for every remote write, not only creates — `packages/sync` reconcile + `plugins/workstream` Linear adapter.
5. Invert the order: extract the reconcile against `plugins/backlog/src/sync.ts` first (the loop that exists), then make workstream the second consumer — `plugins/backlog/src/sync.ts`, `plugins/backlog/src/plugin.ts` (delete `pollMinutes`), `packages/sync`.
```

#### Mistral Vibe (`--enabled-tools read_file`)

```text
Read complete: README, PRINCIPLES, the storage contract, kernel operation model, backlog sync + Linear adapter, workstream, triggers/runs, and the DO entry. Verdict below.

## Verdict

The reconcile rules fit this codebase. The runtime, durability and consumer-readiness claims around them do not. **5/10, confidence 0.7** (no grep in this environment; findings are from reading ~25 files, so absence claims are "not found in the files I read").

## What fits

- `packages/sync` against Effect `SqlClient` with migrations as a prefix factory: `Migration` is `{id, run: Effect<void, SqlError, SqlClient>}` and `migrate({plugin, migrations})` keys its ledger on `(plugin, id)` only (`packages/storage/src/index.ts`), so two consumers each run their own copy. Two catches: SQLite index names are database-global (`INDEX goals_by_thread`, `plugins/goals/src/store.ts`) so the prefix must reach indexes, and the suite deliberately omits `IF NOT EXISTS` to catch replays (`packages/storage/src/testing.ts`).
- Seam per backend with `matchKey: backend.kind` is exactly `backlogTrackerFetch`/`backlogTrackerPush` (`plugins/backlog/src/contracts.ts`, impls registered in `plugins/backlog/src/plugin.ts`). One impl per call, no fan-out.
- The lease pattern is real: `runs.owner`/`lease_until` with epoch fencing (`plugins/runs/src/journal.ts`, migration `003-lease`), plus `Claim{holder,at,until}` on items (`plugins/backlog/src/contracts.ts`).
- Level-triggered base fixes observed bugs. Change detection today is `item.updatedAt > external.syncedAt` (`plugins/backlog/src/sync.ts:82`), and the comment push writes remote then stamps locally (`sync.ts:87`), so a crash duplicates the comment. Persisting `sending` before HTTP is a real improvement.

## What breaks

- **Timers.** Triggers are in-process `Effect.sleep` streams guarded by a per-process `Semaphore`, no election (`plugins/triggers/src/plugin.ts`; its README lists the lease as wanted, not present). Two `notre serve` processes on one database fire everything twice.
- **Durable Object wake.** `AlarmScheduler` exists (`deploy/src/alarm-scheduler.ts`) but is not exported (`deploy/src/index.ts`), `alarm()` throws without a consumer (`deploy/src/worker.ts`), and the DO profile loads no triggers plugin (`deploy/src/worker-app.ts`), exposing only `threads.*`. Point 2 needs wiring the design does not include.
- **Linear.** `trackers/linear.ts` has no pagination (`issues(first: 250)`), no create mutation, no history query; `version` is `updatedAt`; `TrackerChange` is only `Comment | SetState`, no field patch. Point 6's client UUID has no code behind it and I could not verify Linear accepts one. Point 9 means new GraphQL documents plus `plugins/backlog/test/linear-schema.test.ts`.
- **Workstream.** `workstream.ids` is named only in a schema comment (`plugins/workstream/src/markdown.ts:46`) and does not exist; the plugin has no write path to files; front matter decodes with `onExcessProperty: 'error'` (`src/markdown.ts:33`), so a `linear:` key makes existing files malformed. Its jj spawn has no timeout or output bound (`src/repo.ts:26`), unlike `plugins/workspace-jj/src/jj.ts:92`; a scan loop multiplies unguarded child processes.

## What's missing

One durability mechanism, not three. `plugins/runs` already offers `activity(name, effect, {idempotencyKey})` with at-least-once replay; `plugins/integration-queue` does claim-by-insert on a primary key. The design adds outbox, `attempts`, `next_at`, `last_error` beside both and never mentions either (PRINCIPLES Execution 1, Engineering 10). Also missing: uncommitted edits. Workstream reads with `jj --ignore-working-copy` (`src/repo.ts:26`), so a resolved-commit reconcile cannot see a work file edited but not committed — a vcs ref source is the only honest trigger, not a timer. And "guards and approvals see every remote write" holds only if someone contributes them: approvals select by explicit operation-id lists (`plugins/tools-core/src/approvals.ts`), policies ships off.

## Over-built

Four tables and two operator workflows (proposals with `generation` and two-phase accept; `uncertain` with retry/mark-done/abandon and an actor) for a consumer that cannot yet write its local side. While backlog keeps `external{version,syncedAt}` in `backlog_items.data` beside `_sync_link`, there are two sources of truth (Distribution 4).

## Five changes worth most

1. Delete the outbox scheduler; run each remote write as a `plugins/runs` activity with an idempotency key, keeping only `sending`/`uncertain` in sync tables — `packages/sync`, `plugins/runs/src/journal.ts`, `plugins/runs/src/runs-plugin.ts`.
2. Fix the wake path first: export `AlarmScheduler`, give the DO a wake consumer, bridge trigger → wake, decide cross-process election — `deploy/src/alarm-scheduler.ts`, `deploy/src/worker.ts`, `deploy/src/worker-app.ts`, `deploy/src/index.ts`, `plugins/triggers/src/plugin.ts`.
3. Build the workstream write side before the engine needs it: `workstream.ids`, a markdown write operation, a `sync:` front-matter namespace, and `makeJj` for bounds — `plugins/workstream/src/{markdown,contracts,plugin,store}.ts`.
4. Raise the Linear adapter to what the engine assumes: cursor pagination, history document, field patch, create plus verified idempotency, rate limiting — `plugins/backlog/src/trackers/linear.ts`, `src/contracts.ts`, `test/linear-schema.test.ts`.
5. Cut slice 1 to link + outbox + state, and fold backlog's `external` into `_sync_link` in the same change so one fact has one home — `packages/sync`, `plugins/backlog/src/{store,sync,contracts}.ts`.
```

#### Outcome of blind round 2

| Seat               | Blind 1 (rev 2) | Blind 2 (rev 4) |
| ------------------ | --------------- | --------------- |
| Claude Opus 5.5    | 6               | 6 (≈0.7)        |
| GPT 6.2 Sol        | 5               | 6 (high)        |
| DeepSeek 4.1 Flash | 4               | 5 (0.8)         |
| Mistral Vibe       | 5               | 5 (0.7)         |
| **Median**         | **5**           | **5.5**         |

Below the lead's bar of 7, so the build stopped after the pure core (`packages/sync`). Every seat now accepts the
container (pure core, consumer-owned operations, prefixed migrations, `seam` + `matchKey`). What they still object to,
checked on the tree:

1. ✓ **Workstream has no write path.** It reads with `jj --ignore-working-copy` (`plugins/workstream/src/repo.ts:25-26`)
   and writes only its SQLite link table; accepting a proposal, assigning ids and archiving have no writer. Status is a
   fold over landed trailers (`recap.ts`), so accepting a status proposal means landing a trailer, not editing a file.
   (all four)
2. ✓ **The lease must be epoch-fenced**, as `plugins/runs/src/journal.ts:346-380` is, not only owner + `lease_until`.
   (Opus, Flash, Sol)
3. ✓ **The Linear client cannot carry the engine yet**: one 250-issue page, no create, no field patch, no history
   (`plugins/backlog/src/trackers/linear.ts:39-57`, `contracts.ts:636-639`), and it lives inside backlog, so a second
   consumer would copy it. (all four)
4. ✓ **The Durable Object path is not wired**: `AlarmScheduler` is not exported and the Worker profile loads threads
   only (`deploy/src/worker-app.ts`, `deploy/src/worker.ts:28-33`). Revision 4 should say Node-only. (all four)
5. ✓ **Backlog does not fit the field model as is**: append-only comments, imports, dependency links, auto-start, and
   its link lives in the item JSON, so a `backlog_sync_link` would be a second source of truth. (Opus, Vibe, Sol)
6. ⚠ **One durability mechanism**: Vibe and Flash would run each remote write as a `runs` activity; Opus asks only that
   the reason for a separate per-entity intent table be written down. Not settled.
7. ⚠ Unattended trigger-driven writes and approvals (`plugins/triggers/src/pipeline.ts:322`) are undesigned. (Opus)

Sol's own ranking: approve a Node dry-run pilot, hold unattended writes. Flash: invert the order — backlog first.

### 9.12 The stars again, through starboard (owner correction)

The token exists: the vault item `global/starboard-api-token` has no alias, and `secret unaliased` lists it; `secret get
starboard-api-token` resolves it (used through a header file descriptor, never printed). The Agent API
(`/api/v1/me|providers|entries|collections`, read-only, `apps/starboard-api/src/agent-api.ts`) returned 5 278 entries
from two sources, GitHub (5 242) and Tangled (36), and six collections, all built-in views (All saves, GitHub stars,
Pinned, Tangled stars, Unread, Reading queue). Entries carry tags (the repositories' topics), read/pinned flags and
repository metadata; the Agent API exposes no notes field, and the owner has no list of his own there, so the extra
signal over `gh` is the Tangled stars and the tags.

Searched again with tags (`sync-engine`, `sync`, `data-sync`, `replication`, `synchronization`, `linear`, `local-first`,
`offline-first`) and text. New compared with §9.1:

| Entry                                                                                                                                   | Model                                                                                                        | Fit for notrecode                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [wzhudev/reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine) (tags `sync-engine`, `linear`, `data-sync`) | Already in §9.1 as evidence; now the main source of §9.14, the Linear study the owner asked for.             | Study, §9.14.                                                          |
| [makeplane/plane](https://github.com/makeplane/plane) (tag `linear`)                                                                    | Open-source Linear alternative with its own GitHub/Jira importers and integrations ⚠ _(recall, not traced)_. | **Watch**: a second tracker shape for the adapter port, not an engine. |
| [dialog-db/dialog-db](https://github.com/dialog-db/dialog-db) (`local-first`, `sync`)                                                   | Embeddable database for local-first software with version control ⚠ _(README line only)_.                    | **Reject**: a second store model, as TinyBase/Triplit in §3.           |
| Tangled `appa` (`p2p`, `iroh`, `sync`)                                                                                                  | Peer-to-peer file synchronization on iroh.                                                                   | **Reject**: file replication between peers that own both ends.         |
| Tangled `synchub.to` (`mirror`, `sync`, `github`)                                                                                       | Mirrors GitHub repositories to tangled.org automatically.                                                    | **Reject**: one-way mirror, no field ownership.                        |
| Tangled `lexidraw`, `tab`                                                                                                               | An Excalidraw fork syncing to an atproto account; a lightweight atproto sync consumer.                       | **Reject**: atproto record sync, owner-controlled on both ends.        |

Nothing new to adopt; the verdict of §9.1 stands.

### 9.13 Blind round 3 verbatim (revision 5 plus the dry-run pilot and its output on this repository)

Same seats and snapshot; the prompt pasted revision 5 from the plan and the pilot output (the plan is not in the snapshot; the pilot code is).

#### Claude Opus 5.5

```text
OUGABOUGA

# Review: sync engine revision 5 in Harness X (notrecode)

**Score: 5/10, confidence about 0.7.** The core is sound and it is right to drop the outbox in favour of `runs`. But the pilot shows the projection is wrong, and S4 and S6 assume things the code doesn't provide. **Do not start W1 or W2. L1 and a fixed B2 can go ahead.**

## SHOWCASE

### A. Pilot: what the output shows
1. ⚠ **The 74-ticked vs 1-trailer gap is a real data problem, not a display quirk.**
   - Only `plugins/workstream` parses `Work-Done` and `Work-Projection`. The lander (`plugins/integration-queue`) never writes either trailer, so trailers only come from people typing them.
   - Effect of a first real write: Linear gets an issue showing 0 of 182 done, while the repo shows 74 done.
   - There is no baseline or adoption step, and no check that flags "ticked box with no trailer".
   - The trailers-are-the-truth rule only works once trailers are actually being produced.
2. ⚠ **One issue holding 182 items is the wrong unit.**
   - `projection.ts:51-60` turns each `work: plan` file into one issue, including the open-work ledger.
   - Any edit to one item in Linear becomes a proposal on the whole `checklist` field.
3. ⚠ **The tracker read is one unpaginated page.**
   - `linear.ts:49` asks for `first: 250` and nothing more.
   - `plugin.ts:189` guesses completeness with `issues.length < 250`.
   - So "0 candidate links" means nothing on a team with more than 250 issues.

### B. Where the design breaks
1. ⚠ **S4 cannot accept a status change.**
   - `projection.ts:57` computes status as "every item done". It never looks at the plan id's own fold state.
   - So accepting "done" with an empty revision carrying `Work-Done: <planId>` doesn't change the local value, and the proposal stays `accepted` forever.
   - `Work-Revert: <planId>` can't reopen a plan whose items are all done.
2. ⚠ **S4 cannot accept checklist ticks either.**
   - The `checklist` field mixes item text with tick marks, and the marks come from trailers (`projection.ts:55`).
   - S4's "work-file edit for checklist text" ignores the file's checkbox, so a tick made in Linear can never reach `applied`.
3. ⚠ **S6's fixed run id breaks the second sync.**
   - `runs.start` is "Idempotent on `runId`" (`plugins/runs/README.md:24`). With run id `workstream.sync:<binding>`, every later sync just gets the finished run back.
   - A per-pass id fixes that, but then "start only if none is live" becomes check-then-act, and two processes can both start.
   - There is no single-run-per-key primitive in `runs` to lean on.
4. ⚠ **The epoch fence only protects the runs journal.**
   - `StaleEpoch` is raised only by the journal's own fenced writes (`journal.ts:243-273`). Nothing public lets the engine's own tables (links/base, proposals, cursor) write under that fence.
   - Run bodies are replayed on recovery, so the jj and tracker reads have to be activities too. Otherwise a recovered run computes a different plan and its activity names drift. Revision 5 says neither.
5. ⚠ **"Queued for the lander" doesn't match the lander.**
   - `integrations.enqueue` takes a *thread workspace*, and the queue is off by default (integration-queue README).
   - The `vcs.*` operations include `new`, `describe` and `rebase`, but nothing that writes file content.
   - So each accept needs a thread, a workspace and a file edit that no operation provides today.
6. ⚠ **Linear `canceled` counts as done.**
   - `linear.ts:61` puts `canceled` in the closed set, so a cancel in Linear arrives as a "done" proposal.

### C. Over-built for v1
1. `labels` is marked remote-owned, but there is no mirror to apply it to. `applies` has nowhere to go.
2. Status as an empty-diff revision through the lander is a lot of machinery for a single tracker field.
3. `packages/sync/src/contracts.ts:36-55` still has `sending`/`uncertain`/`abandoned`. Revision 5 already plans to drop them; until then they are dead states.

### D. What holds
1. ✓ `reconcile.ts` is pure, compares per field and owner, blocks pushes while a proposal waits, and `conflicts` checks only the patched fields. This is a good core.
2. ✓ Moving remote writes into `runs` activities with an `idempotencyKey` (S5) is the right call. `activity` supports a custom key.
3. ✓ S7 (Node only), S8 (one shared Linear client) and S9 (backlog stays out) are the right scope.
4. ✓ The dry run writes nothing beyond the existing `workstream_thread_links` migration in setup.

### E. Five most valuable changes
1. **Change the projection.** Use per-item fields (`item:<id>` holding text and done), and give plans a status of their own. Status should come from the plan id's fold, or be removed. Files: `plugins/workstream/src/projection.ts`, `recap.ts` (`statesAt`).
2. **Make trailers trustworthy before any write.**
   - Add a `ticked-without-trailer` check.
   - Add a one-off adoption revision carrying the `Work-Done` trailers.
   - Have the lander emit `Work-Done`.
   - Files: `plugins/workstream/src/check.ts`, `trailers.ts`, `plugins/integration-queue/src/plugin.ts`.
3. **Give `runs` two primitives:**
   - one live run per key (a singleton key), with a separate id per pass;
   - a fenced write consumers can call (`withEpoch(sql)`).
   - Then state in the design that reads are activities. Files: `plugins/runs/src/journal.ts`, `run-kind.ts`, `contracts.ts`.
4. **L1 (shared Linear client):** cursor pagination, `canceled` kept separate from `completed`, read by id, create with a client id. Files: `plugins/backlog/src/trackers/linear.ts`, `plugins/workstream/src/plugin.ts` (`trackerIssues`).
5. **Narrow S4 to what exists.** Accept opens a thread with the edit and enqueues it through `integrations.enqueue`. Defer status accept until (1) lands. Files: `plugins/workstream/src/plugin.ts`, `plugins/integration-queue/src/contracts.ts`.

## FEEDBACK NEEDED
1. S13 (updating existing Linear issues without compare-and-set) is the decision that sets W1's scope. Until the owner answers, should W1 be limited to create, pull and propose?
2. Should open-work ledgers be excluded from projection, or split into one issue per section? The pilot shows they shouldn't go through as one issue.

Unverified: nothing was run, by design. Every point above comes from reading the code.
```

#### GPT 6.2 Sol

```text
OUGABOUGA. **5.5/10, high confidence from source inspection. Hold B2, W1 and W2 as designed.** Continue the read-only pilot and a narrow Linear extraction. Typed operations, plugin-owned storage and reuse of `runs` fit the project. The proposed write path breaks at bootstrap, recovery and landing. [README.md](<README.md:10>) · [PRINCIPLES.md](<PRINCIPLES.md:67>)

## SHOWCASE

1. ⚠ **The pilot exposes a bootstrap problem.** On the reported repository data, 74 checked boxes out of 182 became zero done. The projection deliberately counts landed item trailers. Legacy progress needs a reviewed baseline. The fixture asserts one tracker read, zero sync tables, and a create for the plan it also suggests linking. With `links: []`, neither case exercises linked reconciliation. [projection.ts](<plugins/workstream/src/projection.ts:45>) · [plugin.ts](<plugins/workstream/src/plugin.ts:204>) · [sync-plan.system.test.ts](<plugins/workstream/test/sync-plan.system.test.ts:118>)
2. ✓ **Runs fit. The proposed run identity and fence fail.** A fixed binding run ID returns the old completed run on the next scan. Activities replay by run ID and name, so `write:<localId>` can reuse a receipt for a different intent. Recovery respects leases and caps redrives. Explicit resume can take the claim, `RunScope` exposes no fenced domain transaction, and stale HTTP can still complete. `runs.skip` can supply a result without sending. [journal.ts](<plugins/runs/src/journal.ts:297>) · [runs-plugin.ts](<plugins/runs/src/runs-plugin.ts:1943>) · [run-scope.ts](<plugins/runs/src/run-scope.ts:133>)
3. ✓ **The storage model fits. Its transitions need work.** Prefixed `SqlClient` migrations fit. The core retains its own send recovery, never commits the cursor with page effects, and stores no normalizer version. First link adopts remote values, so the next scan can push untouched local differences before promotion. A malformed linked file disappears from projection and can trigger an archive. [storage/index.ts](<packages/storage/src/index.ts:23>) · [sync/store.ts](<packages/sync/src/store.ts:209>) · [reconcile.ts](<packages/sync/src/reconcile.ts:68>)
4. ✓ **S4 fails twice.** A trailer naming the plan ID changes none of the checklist IDs that determine issue status. The lander skips empty-only revisions. The queue also requires a thread workspace and already supports pinning its reviewed source. [projection.ts](<plugins/workstream/src/projection.ts:45>) · [workspaces.ts](<plugins/workspace-jj/src/workspaces.ts:1323>) · [integration-queue/contracts.ts](<plugins/integration-queue/src/contracts.ts:278>)
5. ✓ **Linear history cannot recover overwritten checklist text.** The current client reads one 250-issue page keyed by mutable identifiers and writes comments or status. The SDL supports client UUIDs, but description history omits both Markdown values. Keep Backlog’s timestamp-based imports and comments separate. Node-only fits the threads-only Worker. [linear.ts](<plugins/backlog/src/trackers/linear.ts:48>) · [Linear SDL](<plugins/backlog/test/fixtures/linear-schema.graphql:15590>) · [backlog/sync.ts](<plugins/backlog/src/sync.ts:72>) · [worker-app.ts](<deploy/src/worker-app.ts:18>)
6. ✓ **Authorization needs wiring.** `startOperation` checks grants. `triggers.admit` skips on approval requests. Durable approval must be explicit. The pilot already lets a permitted caller supply both a secret alias and the endpoint that receives the resolved credential. [pipeline.ts](<plugins/triggers/src/pipeline.ts:310>) · [workstream/contracts.ts](<plugins/workstream/src/contracts.ts:149>) · [linear.ts](<plugins/backlog/src/trackers/linear.ts:83>)

Verified by source reads and fixture inspection. Live Linear, landing and crash recovery remain unverified.

## Five most valuable changes

1. **Fix bootstrap.** Review legacy ticks, block creates for unresolved link candidates, and exercise a linked baseline against a nonempty tracker fixture. `plugins/workstream/src/{projection,plugin,check}.ts`, `plugins/workstream/test/sync-plan.system.test.ts`
2. **Make replay safe.** Allocate fresh run IDs with atomic binding admission. Freeze intent payloads and activity identities, fence receipt and base commits, and require read-back for ambiguous sends. Retire the duplicate scheduler after recovery works. `plugins/runs/src/{journal,run-scope,runs-plugin}.ts`, `packages/sync/src/store.ts`
3. **Start with create, pull and propose.** Extract UUID read-back and real pagination. Commit page effects with the cursor, require explicit link promotion, version bases, and defer updates and archives. `plugins/backlog/src/trackers/linear.ts`, `packages/sync/src/{reconcile,store}.ts`
4. **Land title proposals first.** Use isolated, source-pinned workspaces and track proposal generation and queue outcome. Defer checklist and status acceptance until item identity and a landable status edit are defined. `plugins/workstream/src/{plugin,projection,recap}.ts`, `plugins/workspace-jj/src/workspaces.ts`, `plugins/integration-queue/src/plugin.ts`
5. **Bind authority to owner configuration.** Fix project, team, endpoint and credential in the binding. Gate inbox decisions and frozen writes through typed operations. Keep write triggers opt-in. `plugins/workstream/src/{contracts,plugin}.ts`, `plugins/inbox/src/center/actions.ts`, `plugins/triggers/src/pipeline.ts`
```

#### DeepSeek 4.1 Flash (`opencode run`)

````text
OUGABOUGA. Me read code, not plan. Verdict: **no write slices yet**.

**SHOWCASE**

1. **Score: 4.5/10, confidence high (0.85).** Revision 5 fixes the duplicate lease/outbox objection by using `runs`, but S4 is a hard blocker and S6 has a concrete run-identity bug. The pilot proves less than claimed.

2. **S4 status acceptance cannot work with this lander.** `WorkstreamProjection.local` derives `status` only from per-item states (`plugins/workstream/src/projection.ts:47-52`), and `WorkstreamTrailers.parse` only records item ids (`trailers.ts:22-44`); `statesAt` returns a map keyed by those ids (`recap.ts:182-185`). A `Work-Done: <plan-id>` trailer changes nothing. Worse, the accept revision is empty-diff, and both landers skip empty tips:
```diff
- S4: empty-diff revision with `Work-Done: <id>`, queued for the lander
+ tooling/land/jj.ts:282        latest(::workspace@ ~ empty())
+ plugins/workspace-jj/src/workspaces.ts:1325  revisions.find(r => !r.empty)
+ plugins/workstream/src/projection.ts:51      status from item states only
```
So “accept done” can never reach `trunk()`. There is also no queue operation for a revision built on `trunk()`: `integrations.enqueue` takes a **thread** (`plugins/integration-queue/README.md:28-36`), and `vcs.new` moves the working copy (`plugins/workspace-jj/src/vcs-contracts.ts:271-279`). “Lander refused → back to open” has no callback either; `tooling/land` just exits with a code.

3. **S6’s fixed run id is a one-shot trap.** `runs.start` is idempotent on `runId`; `createRun` is `INSERT OR IGNORE` and a non-created run returns the existing summary (`plugins/runs/src/journal.ts:297-310`, `runs-plugin.ts:1378`, `:818`). `workstream.sync:<binding>` therefore runs once, ever: the second sync returns the old completed run and does nothing. “Started only if none is live” is not what `runs.start` does. Use a fresh id plus a durable binding lock, or query unsettled runs.

4. **“Every engine write through the run’s epoch fence” is unimplemented and awkward.** `packages/sync/src/store.ts` takes a raw `SqlClient` and its writes never mention epoch; coupling it to the `runs` schema breaks its “domain-free” contract. That needs a fence parameter/transaction, not a sentence.

5. **The pilot does not prove the design on real data.** The real run had no Linear issue and no key, so it exercised only **creates** against an empty remote: zero updates, proposals, adopts, archives, echoes, conflicts. The remote read is the existing `backlog.tracker.fetch`, a fixed `first: 250` single page (`plugins/backlog/src/trackers/linear.ts:48-54`, `:124-131`); `read.complete` is just `issues.length < 250` (`plugins/workstream/src/plugin.ts:221`). On a real team with 250+ issues, the plan silently sees a prefix. The synthetic test is the only evidence for trailer-derived marks.

6. **The real-data 0/182 done is the signal.** 74 boxes are ticked but only 1 revision has `Work-Done`. If that trailer names the plan/node (as S4 implies), the pilot itself proves the status model ignores it. If it names no item, the run never exercised the done path. Either way, day-one create publishes a 182-item issue with 0 checked — honest by the trailer rule, demoralising in practice. Need a preflight warning or a one-time bootstrap policy before W1.

7. **First link silently overwrites a real issue.** `reconcile` adopts the remote values as base when `link.base === null` (`packages/sync/src/reconcile.ts:74-79`); the **next** scan sees local ≠ base on local-owned fields and pushes (`:107-110`). Rule 4 says “proposes nothing automatically until promoted”, but no promotion state exists. Confirming a candidate will overwrite the tracker with the repo’s trailer-derived values.

8. **Accept can apply a value the person never saw.** `upsertProposal` updates `to` in place and bumps `generation` (`store.ts:199-201`), but `decide` checks only `state === 'open'` and uses the current `to` (`:303-315`). A stale inbox action accepts the newer remote value, or silently no-ops. `generation` is written and ignored.

9. **S10 is policy, not mechanism.** `workstream.sync` is exposed as an agent tool (`plugins/workstream/src/plugin.ts:37-85`); “user-asked only” is a description convention, not a guard. A trigger fire does not park on approval: `ApprovalRequired` becomes `skipped` at admit (`plugins/triggers/src/pipeline.ts:322-323`). Also, proposals would be ordinary `notification` rows, not “needs action” (`plugins/inbox/src/contracts.ts:36-40`).

10. **Over-built and missing.** `packages/sync/src/store.ts` is 324 lines of `claim/recover/resolve/retry/next_at/sending/uncertain` plus tests that S5 says to delete; keep `reconcile.ts` and the link/proposal tables, drop the rest. Missing: cursor read/write, page-scoped cancellation (`record` cancels every pending write not in the plan, `store.ts:219-221`), archive in L1, and a shared `TrackerIssue` (workstream duplicates backlog’s at `projection.ts:14-21` vs `plugins/backlog/src/contracts.ts:610-623`).

**Proceed?** No. Do L1 and a real-tracker pilot first; rework S4 and S6; then W1.

**5 most valuable changes**
1. Rework status acceptance and the lander path: `plugins/workstream/src/projection.ts`, `plugins/workstream/src/recap.ts`, `tooling/land/jj.ts`, `plugins/workspace-jj/src/workspaces.ts`.
2. Replace the fixed run id with a fresh run + durable binding lock: `plugins/workstream/src/plugin.ts`, `plugins/runs/src/runs-plugin.ts`, `plugins/runs/src/journal.ts`.
3. Freeze intents across recovery and add page-scoped cancellation + cursor: `packages/sync/src/store.ts`, `packages/sync/src/contracts.ts`.
4. Build the real Linear adapter (pagination, `issueHistory`, create, archive) before W1: `plugins/backlog/src/trackers/linear.ts`, `plugins/backlog/src/contracts.ts`, `plugins/workstream/src/plugin.ts`.
5. Make accept/reject person-only and generation-checked, with actionable inbox rows: `packages/sync/src/store.ts`, `plugins/workstream/src/contracts.ts`, `plugins/inbox/src/contracts.ts`.
````

#### Mistral Vibe

```text
**Verdict: 6/10** (fit with *this* codebase, now). Confidence: high on every claim below — all read in the snapshot, none executed.

Revision 5 fixes placement well: remote writes belong in `runs`, proposals in the inbox, status in trailers. It then deletes its own machinery to borrow APIs that don't exist, and its first consumer's projection contradicts its own source of truth.

**The pilot proves the harness, not the design.** It genuinely writes nothing (`sync-plan.system.test.ts` asserts no `%sync%` table and one `query Issues` document). But it exercises none of the port shapes the design rests on: `SyncReconcile.plan` takes `remote: RemoteEntity[]`, and `PullPage.complete` never reaches `reconcile.ts`. The read is one page — `plugin.ts` hardcodes `trackerPage = 250` to mirror backlog's `issues(first: 250)`, and infers `complete: issues.length < 250`. That is the guess rule 8 forbids, plus two constants in two plugins that must stay equal.

**"0 of 182 done" is not data; it is the blind spot.** `WorkProjection.local` derives status and checklist only from `WorkstreamRecap.statesAt`, a trailer fold. Nothing in this snapshot emits `Work-Projection: ticks`: `plugins/workstream/src/trailers.ts` parses it, and there is no lander to write it (`integrations.enqueue` queues thread workspaces, not revisions). Every ticked box is hand-ticked, so the projection reads 0 by construction and the first create publishes a Linear issue claiming 0/182 on a plan 74/182 done — the exact overwrite WH28 exists to prevent, pointed outward.

Two more pilot defects. The checklist is lossy: `projection.ts` joins `item.text`, which `markdown.ts` already stripped of `^id` and `#user`; the test's expected `'- [x] Highlight\n- [ ] Edit'` proves the ids are gone, so 182 boxes cannot map back, and accepting a checklist proposal writes a file that fails `workstream.check`. And a typo archives a live issue: `workFiles()` silently drops unparseable files (`file === undefined ? [] : [file]`), while `reconcile.ts` archives any link whose `localId` is absent — with no local-completeness signal, the mirror of the missing remote one. Rule 8 guards inferred deletes and leaves inferred archives wide open.

**S5/S6: half right, one regression.** `runs` does give a journaled step with a caller-supplied key, redrive (`maxRedrives`, default 3), retry, approvals, watch. But the epoch never leaves `journal.claim` — no public operation carries it — so S6's fence needs an uncosted `runs` change. Worse, `run_activities` dedupes on `(run_id, name)`; `write:<localId>` is safe only if the patch cannot change between crash and redrive. Deleting `sending` deletes precisely that guard: today the partial unique index `WHERE state IN ('pending','sending','uncertain')` plus `enqueue`'s `if (current.state !== 'pending') return` stops a newer scan overwriting an in-flight patch, and `confirm` acts only on `sending`. Keep an in-flight marker. Also `runs.start` is `INSERT OR IGNORE` on `runId`, so reusing `workstream.sync:<binding>` after a settled run no-ops — "start only if none is live" has no race-free claim.

**S4 is miscast as wiring.** `vcs.new`/`vcs.describe` exist and trailers survive landing (`withTrailers` is idempotent; integrate fills only *empty* descriptions). But every path filters empty revisions (`workspaces.ts:1043`, `landing.ts:50`), `integrations.enqueue` takes a thread, and no operation edits work files. The status half is unimplementable today.

**S8/S10 are not as described.** `trackers/linear.ts` has no cursor, no `updatedAt` window, no read-by-id of issue fields, no `issueCreate`, no `issueHistory` — that is a new client, not an extraction, keeping only an SDL test over four documents. S10's premise is thinner: `ApprovalRequired`→`skipped` applies to trigger *admit* only; an action hitting approval settles `failed`, triggers run as kind `automation`, absent from `approvalIssuers`, with no per-trigger write flag. The inbox half is sound (`plugins/reviews/src/notification.ts` is the precedent).

**Over-built:** `attempts`/`next_at`/`last_error`/`resolved_by` and six `Intent` states duplicate `runs` with no consumer yet.

**Proceed to write slices? No.** S5, S8-first, S9, S10 are right; W1 rests on an exposed epoch, an in-flight guard, and an empty revision the lander rejects — and the pilot says the value it would write is wrong here.

**Five most valuable changes**
1. `remoteComplete`/`localComplete` in the plan; gate archive and proposals on them — `packages/sync/src/reconcile.ts`, `contracts.ts`, `store.ts`.
2. Keep an in-flight marker instead of deleting `sending`; freeze the patch for the activity's life — `packages/sync/src/store.ts`, `contracts.ts`.
3. Stop losing `^id`/`#user` in the tracker body — `plugins/workstream/src/projection.ts`, `markdown.ts`, `test/sync-plan.system.test.ts`.
4. Real cursor/complete from one adapter; delete `trackerPage` — `plugins/workstream/src/plugin.ts`, `plugins/backlog/src/trackers/linear.ts`.
5. Fail the pilot on malformed work files instead of reading absence — `plugins/workstream/src/plugin.ts`, `src/check.ts`.
```

#### Outcome of blind round 3

| Seat               | Blind 1 (rev 2) | Blind 2 (rev 4) | Blind 3 (rev 5 + pilot) |
| ------------------ | --------------- | --------------- | ----------------------- |
| Claude Opus 5.5    | 6               | 6               | 5 (≈0.7)                |
| GPT 6.2 Sol        | 5               | 6               | 5.5 (high)              |
| DeepSeek 4.1 Flash | 4               | 5               | 4.5 (0.85)              |
| Mistral Vibe       | 5               | 5               | 6 (high)                |
| **Median**         | **5**           | **5.5**         | **5.25**                |

Below 7: no write slice. All four say do not start W1/W2; L1 (the Linear client) and a fixed projection may go ahead.
Their findings, checked on the tree:

1. ✓ **S6's fixed run id runs once, ever**: `runs.start` is idempotent on `runId` (`createRun` is `INSERT OR IGNORE`,
   `plugins/runs/src/journal.ts:297-310`). A fresh id per pass needs an atomic one-live-run-per-binding admission that
   `runs` does not have, and the claim epoch is not exposed to a consumer's own tables. (all four)
2. ✓ **S4 cannot accept a status change or a tick**: status is computed from item states only
   (`plugins/workstream/src/projection.ts`, `statesAt`), so a `Work-Done: <plan id>` changes nothing; empty-diff
   revisions are skipped by both landers (`plugins/workspace-jj/src/workspaces.ts:318,718` filter empty revisions,
   `tooling/land/jj.ts:282` `~ empty()`); `integrations.enqueue` takes a thread, and no operation writes work-file content.
   (all four)
3. ✓ **The pilot's own data is the warning**: 74 ticked boxes, one `Work-Done` revision; a first create would publish
   0 of 182 done. Trailers are only typed by people; nothing emits them. A bootstrap policy is needed before any write.
   (all four)
4. ✓ **Projection defects**: one 182-item issue is the wrong unit; the checklist drops `^id`, so a checklist proposal
   cannot map back; a malformed work file disappears and its linked issue would be archived (`workFiles` drops
   unparsed files, `reconcile.ts` archives absent links). (Opus, Vibe, Sol)
5. ✓ **Engine-core defects**: first link adopts, then the next scan pushes local differences (no promotion state);
   `decide` ignores `generation`, so a stale inbox action accepts a newer value; `record` cancels every pending write
   the plan omits, which is unsafe for a partial plan; `sending`/`uncertain` are still in `packages/sync` while S5 drops
   them. (Flash, Sol, Vibe)
6. ✓ **The read is one 250-issue page** and `complete` is guessed from its size (`plugins/workstream/src/plugin.ts`,
   `trackerPage`). (all four)
7. ⚠ Linear `canceled` maps to closed, so a cancel would arrive as "done" (`linear.ts:61`). (Opus)

### 9.14 The owner's bar: "at least as good as Linear's own sync engine" (replicate-best + ask-rephrased)

Source for Linear's engine: Wenzhao Hu's reverse-engineering of the Linear web client
([wzhudev/reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine), read 2026-12-07; the
owner starred it), cross-checked with Linear's talks already cited in §3. What it does, chapter by chapter:

1. **Models and object pool.** Models declared with decorators in a `ModelRegistry`, made observable (MobX); load
   strategies `instant | lazy | partial | explicitlyRequested | local`; a schema hash invalidates the local store.
2. **Local store and bootstrapping.** One IndexedDB database per workspace plus a registry database; full, partial and
   local bootstrapping; `lastSyncId` (one global counter, the database version) decides whether the client is current;
   `firstSyncId` marks the full bootstrap.
3. **Lazy hydration.** `LazyReferenceCollection`/`LazyReference` load on access, from IndexedDB first, else over the
   network through partial indexes (e.g. `issueId`) or sync groups.
4. **Transactions.** A property set updates the in-memory model at once and records the old value; `save()` builds an
   `UpdateTransaction`; transactions created in one microtask share a `batchIndex`; four queues (created, queued,
   executing, persisted); queued ones are persisted in `__transactions` and replayed after a restart; a batch becomes one
   GraphQL request with aliased mutations, bounded by count and size; each mutation answers a `lastSyncId`; a rejection
   rolls the in-memory change back. The model tables in IndexedDB change only when the server's delta arrives. The
   write-up itself notes that a replayed, non-idempotent transaction can be applied twice.
5. **Delta packets.** A socket pushes ordered deltas (with `IssueHistory` entries) to every client, the mutator
   included; unconfirmed local transactions are rebased on top; conflicts are last-writer-wins per field.
6. **Undo/redo.** Transaction-based: each transaction type knows its inverse.

notrecode is a client of Linear's public GraphQL API, not of this protocol: no `lastSyncId` stream, no socket deltas
(webhooks exist, unordered, and cannot reach a laptop), no compare-and-set on `issueUpdate`, but client UUIDs on
create and per-field `IssueHistory`. Ask-rephrased (verbatim below) asked four fresh seats which mechanisms carry over.

| Linear mechanism                                                | Seats                                       | Verdict for notrecode                             | Why, and where it lands                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Observable object pool                                          | Opus, Flash, Sol copy; Vibe copy            | **Skip in the engine**                          | Views are thin and read operation results (golden rule 12); the web shell's own live data is a separate concern (LiveStore/Effect Sync watch in §3, §9.1).                                                                                     |
| Local store, subset of the server truth                         | all adapt to SQLite                         | **Adapt**                                       | `base_json` per link is the last confirmed remote state; plugin SQLite, never IndexedDB. Already in `packages/sync`.                                                                                                                           |
| Optimistic edit, applied locally first                          | all copy/adapt                              | **Copy, by construction**                       | The local edit is a commit: always instant, offline, never waiting on the network (S1).                                                                                                                                                        |
| Rollback on rejection                                           | Opus, Flash, Sol adapt; Vibe "compensation" | **Adapt: surface, never revert**                | A person's landed commit is not rolled back because Linear refused it: the write fails visibly with a hint (`last_error`) or becomes a proposal.                                                                                               |
| Batched transactions (one request, aliased mutations, size cap) | Sol copy                                    | **Copy in L1**                                  | One desired write per entity per pass, several entities per GraphQL request with aliases, bounded by size.                                                                                                                                     |
| Persisted queue replayed after restart                          | all copy                                    | **Copy, closing Linear's own gap**              | Intents in SQLite plus `runs` activities; Linear's write-up admits double-apply on replay — we resolve a replayed create by its client UUID and an update by the field-scoped read (S5).                                                       |
| Global `lastSyncId`                                             | all skip for the foreign side               | **Skip; per-source cursors**                    | No public total order. Our order is the landed commit (repo side) and Linear's `updatedAt` with an overlap window (tracker side).                                                                                                              |
| Delta packets over a socket                                     | all adapt to webhooks-as-hints + polling    | **Adapt**                                       | Webhooks only wake a pull (a server-hosted install can receive them; a laptop polls); the pull with its cursor is the truth (keeper.sh's rule, §9.1).                                                                                          |
| Rebase unconfirmed local transactions on deltas                 | Opus, Flash adapt; Vibe skip                | **Adapt as the three-way, field-scoped check**  | `SyncReconcile.plan` against the base plus `conflicts` at dispatch is our rebase; a repo-owned conflict becomes a proposal, not a merge.                                                                                                       |
| Full / partial / local bootstrap                                | all adapt                                   | **Adapt, and add a bootstrap policy**           | Local = start from SQLite with no network; partial = the `updatedAt` window; full = first link (adopt, propose nothing). Blind round 3 adds the missing piece: legacy ticks without trailers need a reviewed baseline before the first create. |
| Lazy hydration, sync groups                                     | Opus, Sol scope only; Vibe copy             | **Skip; scope by team/project**                 | One team's issues fit a page set; a binding names its team/project, which is the sync-group analogue.                                                                                                                                          |
| Last-writer-wins per field                                      | all skip for repo-owned fields              | **Skip for repo-owned, keep for tracker-owned** | WH28: a tracker edit to a repo-owned field is a reviewable change; tracker-owned fields apply.                                                                                                                                                 |
| Transaction undo/redo                                           | all adapt                                   | **Adapt**                                       | Accept is a revision (revertible with jj); reject is a recorded decision; both reversible.                                                                                                                                                     |

What would make it **feel** like Linear (all four seats, merged): instant local writes and reads; a per-node sync state
(queued / synced / awaiting review / failed with why); never losing an edit; one review inbox with a field diff and
its provenance (commit or tracker history entry); our own writes never echoing back; a warm start from SQLite with
the network catching up behind it. Ideas taken: Opus's "history as compare-and-set after the fact" (already S13's
history check), Sol's dry run of accepting a proposal (show the git diff and the tracker writes it would cause), Flash's
"remote intent ledger" from `IssueHistory`, so a tracker edit carries who and when into the proposal.

Where notrecode can be **better** than Linear's client, because its truth is git: every accepted tracker edit is an
attributed, reviewable revision; history is never rewritten; a replayed create cannot duplicate.

#### Ask-rephrased verbatim (prompt `l1`, from `~/.cache/r76-seats`, no repository context)

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.

A self-hosted developer tool keeps its state in per-extension SQLite and runs as a long-lived local process (laptop or server). Its owner wants a reusable sync mechanism for anything with a local and a remote state, and sets the bar explicitly: "at least as good as Linear's own sync engine — its behaviour and its self-sync". First consumer: a planning tree kept as Markdown files in git (landed commits are the truth; status comes from commit trailers) mirrored both ways with a team's Linear workspace, which the tool only reaches through Linear's public GraphQL API (no access to Linear's internal sync protocol, no compare-and-set on updates, client-chosen UUIDs accepted on create, per-field issue history available). A tracker edit to a repository-owned field must reach a person as a reviewable change, never an overwrite.

Linear's own engine, as documented by its talks and a public reverse-engineering: an in-memory object pool of observable models; a local IndexedDB store; optimistic local edits turned into transactions batched per tick, persisted in a local queue and replayed after restart, rolled back when the server rejects them; a global monotonically increasing sync id; delta packets pushed over a socket and applied in sync-id order, with unconfirmed local transactions rebased on top; full, partial and local bootstrapping; lazy hydration of collections through partial indexes and sync groups; last-writer-wins per field; transaction-based undo/redo.

Questions:
1. Which of those mechanisms carry over to a tool that is a client of someone else's public API rather than the owner of the server, and which do not? Say for each: copy, adapt (how), or skip (why).
2. What would make this tool's sync FEEL as good as Linear to its user, given it cannot have Linear's server?
3. What other engines or products get closest to Linear's quality in this foreign-API situation, and what to take from them?
4. One idea we would not think of.
```

##### Claude Opus 5.5

```text
OUGABOUGA

**SHOWCASE**

**A. What carries over from Linear's engine**

1. **Object pool of observable models:** copy. Keep it in the process, backed by SQLite.
2. **Local IndexedDB store:** copy, using SQLite per extension.
3. **Optimistic transactions with a persisted, replayed queue:** copy. Creates can be retried safely because Linear accepts client-chosen UUIDs. Updates cannot, so before retrying, check the per-field issue history to see whether the write already landed.
4. **Rollback when the server rejects:** adapt. A rejection should become a visible conflict, not a silent revert.
5. **Global sync id:** adapt. There is no shared server, so keep a local monotonic log plus one cursor per source: the git commit SHA and Linear's `updatedAt`.
6. **Delta packets over a socket:** adapt. Use Linear webhooks where a server can receive them. Otherwise poll `updatedAt > cursor` with an overlap window. On the git side, use hooks or a file watcher.
7. **Rebasing unconfirmed local edits:** adapt into a three-way merge per field against a stored base snapshot. This replaces the compare-and-set the API lacks.
8. **Full, partial and local bootstrapping:** adapt. Full is the first import, partial covers one team or project, local is a warm start from SQLite.
9. **Lazy hydration and sync groups:** mostly skip. A planning tree is small, so a scope setting is enough.
10. **Last-writer-wins per field:** skip for repository-owned fields. A tracker edit to one of those becomes a proposed commit or PR. Keep last-writer-wins for fields Linear owns.
11. **Transaction undo/redo:** adapt. Local undo is an inverse change; for landed work it is `git revert`.

**B. What makes it feel like Linear**

1. Local writes are instant and the tool works offline.
2. Each item shows its sync state: pending, confirmed or conflict.
3. An edit is never lost, and conflicts go to one inbox with a diff.
4. The tool ignores its own writes when they come back, so nothing loops or flickers.
5. A warm start shows data in under a second; webhooks keep remote changes to a few seconds.

**C. Engines worth copying from**

1. **Replicache / Zero:** replay mutators on top of server state, and track a `lastMutationID` per client.
2. **Exalate / Unito:** per-field sync rules for each side, and origin markers that stop sync loops.
3. **Syncthing / Unison:** a stored base for three-way merges.
4. **git-bug bridges:** keep git as the source of truth and import tracker edits as commits.

**D. The idea you might miss**

Use issue history as a compare-and-set after the fact. Write, then read that field's history. If someone else wrote between your base and your write, restore their value and open a review. That gives you compare-and-set behaviour without it existing in the API.

**FEEDBACK NEEDED**

1. On a laptop, Linear cannot reach a local webhook. Is polling every 5–10 seconds acceptable there, or should a server relay the webhooks?
```

##### GPT 6.2 Sol

```text
OUGABOUGA

## SHOWCASE

1. **Mechanisms**

   1. **Copy** observable models and per-tick batching. **Adapt** IndexedDB to SQLite. Commit local edits with their outbox entries and remote observations with their checkpoints. Replay on restart. Persist create UUIDs before sending and look them up after ambiguous failures.
   2. **Adapt** optimism as an overlay rebased on confirmed reads. Roll back rejected overlays and keep the drafts. Undo cancels unsent intents or queues a compensating change.
   3. **Skip** Linear’s global sync ID and ordered socket deltas. Both depend on its private log. For self-sync, give your own clients a durable sequence, push and replay. For GraphQL, treat webhooks as hints, poll with overlap and reconcile periodically, including deletions.
   4. **Adapt** local, partial and full bootstrap. Open from SQLite, fetch the visible scope first and reconcile the full scope in the background. Hydrate collections lazily with local indexes and scoped GraphQL queries in place of sync groups.
   5. **Skip** cross-system last-writer-wins. Compare fields against their last synced values. Derive Git-owned values from landed commits and status from trailers. Turn each external edit to those fields into a deduplicated review proposal from Linear history, even when current values agree. Use field-scoped writes and verify afterward. Concurrent writes can still race without compare-and-set.

2. **Feel.** Read and respond immediately, work offline and catch up automatically. Show what’s queued, synced or awaiting review. Keep the journal and retries reusable. Let adapters define stable identity, field ownership and remote guarantees.

3. **Closest examples.** Superhuman on Gmail for responsive local interactions. rclone bisync for saved baselines and preserving both versions on conflict. Unito for field-level sync direction.

4. **Idea.** Give reviewers a dry run of accepting a proposal. Show both the Git diff and the tracker mutations that landing it would enqueue. Link each field back to its commit or tracker history entry.
```

##### DeepSeek 4.1 Flash

```text
1. **Copy:** in-memory observable pool; durable local replay queue after restart; local transaction-based undo/redo. **Adapt:** SQLite instead of IndexedDB for cache/outbox/cursors/idempotency; optimistic batched edits only for remote-owned fields—repo-owned fields become reviewable patches; rollback only validation errors, while conflicts become proposals; bootstrap scopes per team/query; lazy hydration to GraphQL pagination/filtering; per-field LWW only for remote-owned fields; rebase unconfirmed edits per field, but repo-owned edits rebase into reviewable patches. **Skip:** global sync id, socket delta ordering, and server-authoritative rollback—foreign API exposes none; use per-object versions/updatedAt, per-field history, cursors, idempotency keys, polling/webhooks.

2. Feel: instant local reads/writes; durable outbox and pending badges; fast scoped bootstrap; stable client UUIDs; idempotent retries; no lost edits; clear conflict/review inbox; provenance; deterministic git↔SQLite↔Linear reconciliation; offline queue; hidden latency; explainable conflicts. Self-sync via SQLite + file watcher + git, not a fake Linear socket. Tracker edits to repo-owned fields always appear as PR/patch proposals.

3. Closest: Replicache/Zero—optimistic mutations, rebase, sync protocol; adapt with a local bridge. PowerSync/ElectricSQL—local DB synced through API connectors. PouchDB/CouchDB—checkpoints/revisions/conflicts. Automerge/Yjs—local-first merge, useful for proposals/cache. Git/trailers—reviewable authority. Take idempotency, cursors, outbox, rebase, conflict inbox, patch semantics.

4. Idea: build a “remote intent ledger” from Linear’s per-field history: convert every remote edit into an attributed operation, coalesce it into proposed git patches, and convert accepted patches into idempotent creates/updates. Review becomes the merge algorithm, with Linear as an untrusted event source.
```

##### Mistral Vibe

```text
**1. Mechanism by mechanism**

*Copy:* the observable object pool plus a local store (SQLite per extension instead of IndexedDB); full / partial / local bootstrap; lazy hydration, because GraphQL field selection and per-object fetches *are* partial indexes; transaction undo/redo, which is purely local inversion of your own log.

*Adapt:* optimistic edits survive, but rollback becomes **compensation** — compute the inverse mutation before sending, since nothing can abort server-side. The durable queue becomes an intent log keyed by your client UUID, so replay after restart is idempotent on create. The global sync id must be synthesized: a local monotonic sequence for *your* ordering, plus per-object `updatedAt` as the foreign version — never treat it as a total order. Delta packets become **hints**: webhooks and `updatedAt` filters, unordered and at-least-once, each triggering a refetch by id, with polling as fallback.

*Skip:* sync-id-ordered application and rebasing on top (no total order exists to rebase against); last-writer-wins as a conflict policy (without compare-and-set, LWW means silently clobbering a stranger); server-authoritative rejection.

**2. What makes it feel equal**

Latency hiding is table stakes. The real difference: make the local store authoritative for intent and the network a reconciler. Instant cold start from cache, nothing blocked on a round trip, a durable queue so a crash loses nothing, explicit per-object state (pending / conflicted / stale) instead of silent reversion, and one stable local ordering that remote data can never reshuffle. Per-field history gives you better conflict UX than Linear has.

**3. Nearest neighbours**

Zero/Replicache: mutation log, optimistic apply, rebase, poke-as-hint. Jujutsu: conflicts as first-class committable objects, not errors. CalDAV RFC 6578 and Graph `/delta`: sync token, tombstones, invalid-token → full resync. PowerSync/Electric: SQLite substrate, shape-scoped partial sync. Notion-style polling etiquette where webhooks are absent.

**4. The non-obvious idea**

Mirror remote into a git ref (`refs/linear/main`) and make sync a three-way merge against a stored base. Then repository-owned divergence is a real merge conflict or a PR, so the reviewable-change rule falls out of git for free; the op-log lives on a `sync` ref, making restart-replay `git log` and rollback `git revert`.
```

### 9.15 Blind round 4 verbatim (revision 5.1: L1, exclusive keys and runs.lease, status marks, baseline, per-item projection, promotion)

Same seats and snapshot; the prompt pasted revision 5 from the plan, the 5.1 changes and the pilot rerun on this repository (182 creates, all open; 74 baseline entries; `ready: false`). Revision 5.1 as pasted:

```text
Revision 5.1 (changes after the third outside read; each landed with a failing-first test, all in the snapshot):

1. Linear client extracted (slice L1): packages/linear (`@notrecode/linear`) reads every page of a team's issues through the cursor (a page claiming more without a cursor fails, it never stops short), reads one issue by id, creates with the caller's UUID and reads the issue back by that id when the answer is lost, answers an update with the stored issue (so the echo of our own write is known), sends several updates as one aliased request (bounded per request), reads an issue's history page by page, and reports a 429 with its retry-after. Every document validates against Linear's SDL (plugins/backlog/test/linear-schema.test.ts). The backlog tracker now reads and writes through it, so its 250-issue cutoff is gone and the dry run's `complete` is no longer guessed.
2. Run identity and fence (S6 reworked): `runs.start` takes `exclusiveKey`; a partial unique index over live runs admits one run per key, a start while one is live answers that run, a settled run frees the key. So each sync pass gets a fresh run id and `exclusiveKey: workstream.sync:<binding>`. `runs.lease { runId }` answers state, claim epoch, owner and lease end, so a plugin keeping its own tables fences on the epoch through an operation, not by importing the journal (plugins/runs/src/{contracts,journal,runs-plugin}.ts, test plugins/runs/test/exclusive-start.test.ts).
3. Status acceptance (S4 reworked): a checklist line may state its status with ` #done` or ` #open`, which wins over the trailer fold. Accepting a tracker status change is therefore a one-line edit of the work file — a non-empty revision the lander takes like any other — never an empty trailer-only revision. Title acceptance edits the line's text. (plugins/workstream/src/markdown.ts, projection.ts)
4. Bootstrap (S15): the dry run lists every box ticked with no landed `Work-Done` and no ` #done`, with the choice to make (land a reviewed revision with the trailer, mark the line, or untick it), and reports `ready: false` while any remains. A box alone never publishes "done".
5. Projection: one tracker issue per checklist item (not one issue per plan); the issue body names the plan and keeps the item's `^id`; items without an id are listed, not projected. A work file that does not parse is listed with a hint, its items are not synced, and the pass archives nothing (`localComplete: false`).
6. Engine core (packages/sync): a link to an existing remote issue is adopted (its values become the base) and then waits for a person's explicit promotion — until then its differences are listed and nothing is pushed or archived; issues the engine created are promoted from the start. A decision on a proposal carries the generation the person saw; a proposal refreshed since is refused with what it proposes now.

Still not done (write slices, not started): the `workstream.sync` run kind with remote writes as `runs` activities fenced through `runs.lease`; the review inbox; `sending`/`uncertain` still live in packages/sync/src/store.ts until that slice replaces them with activities. Whether to auto-update existing Linear issues without compare-and-set is the owner's open call.
```

#### Claude Opus 5.5

```text
OUGABOUGA. Score **6/10, confidence medium-high.** Core small, clean, closes most old objections. Not ready for first write slice: fence still not real fence, and 5.1 adds new holes.

## SHOWCASE

**A. Earlier objections**
1. ✓ Fixed run id: closed. `exclusiveKey` plus partial unique index (`plugins/runs/src/journal.ts:128-129`, `exclusive-start.test.ts`).
2. ✓ Empty status revisions: closed by line marks ` #done`/` #open` (`markdown.ts:128-146`). New debt: see B3.
3. ✓ Ticked boxes without trailers: closed. `baseline` list plus `ready: false` (`projection.ts:75-88`, `plugin.ts:244`).
4. ✓ 182-item issue: closed. One issue per checklist item (`projection.ts:54-69`).
5. ⚠ Dropped ids: half closed. Items without id get listed. But if a linked line loses its `^id`, its issue still gets archived, because `localComplete` only goes false for malformed files (`plugin.ts:233`). B2 slice not landed.
6. ✓ Archive on malformed file: closed (`reconcile.ts:266`).
7. ✓ Adopt-then-push: closed by `promoted` gate (`reconcile.ts:223-227`).
8. ⚠ Stale decisions: generation check exists (`store.ts:323`), but accepted proposals can freeze. See B2.
9. ✓ 250-issue page: closed by `allPages` (`packages/linear/src/client.ts:145-165`). Cost: every pass scans whole team. No `updatedAt` window (S8 promised one), and `cursor` column never used.

**B. Still breaks**
1. **Fence is check-then-write, not fence.** `runs.lease` is a query, and its own description says "checks the epoch before writing" (`contracts.ts:279-287`). Journal fences inside SQL with `WHERE epoch = ?` (`journal.ts:276-284`, `480-483`). Workstream tables cannot do that through an operation. If process pauses past its lease, stale driver still writes. S6 claim not true as built.
2. **Accepted proposal stuck forever.** Remote moves again after accept. `reconcile.ts:249` proposes again, but `upsertProposal` silently ignores `accepted` rows (`store.ts:207`). Result: never `applied`, never reopened, base never advances. No test covers it.
3. **Two sources for status.** Projection reads `#done`/`#open` (`projection.ts:50-51`). Recap and changelog fold trailers only (`recap.ts:103-106`). Accept "done" from Linear: tracker says done, changelog never does. `#open` over a landed `Work-Done`: opposite. Breaks PRINCIPLES "one source of truth per fact".
4. **`body` is local-owned but generated** (`projection.ts:12,63`). Any Linear description edit becomes a proposal nobody can accept, because no line to edit. Also: retitle a plan or move its file, and every item in that file gets a body update.
5. **Candidate link also planned as create.** Pilot test asserts `bbbb0001` is a create AND a candidate for ENG-7 (`sync-plan.system.test.ts`). `ready` ignores candidates, so `dryRun: false` duplicates existing issues. Pilot read a tracker with zero issues, so real data never showed this.
6. **Older commit accepted.** `to` comes from caller (`plugin.ts:207`). `record` overwrites `scanned_commit` with no ancestry check (`store.ts:246`). Sync at old revision pushes old values.
7. **Parked runs hold the exclusive key.** "Live" means not completed, failed or cancelled (`journal.ts:129`), so `paused` and `waitingApproval` keep the key. One failed send now blocks whole binding. Coarser than per-entity `uncertain` it replaces.
8. Canceled Linear issue maps to `closed`, then to `done` (`backlog/src/trackers/linear.ts:33,40`). Gives wrong "done" proposal.
9. `remoteId` is `identifier` (ENG-123), which changes when issue moves team. Linear UUID `id` is stable.
10. Same id in two files gives two creates for one entity. Dry run never runs `check` (`check.ts:49` has `duplicate-id`).
11. ⚠ Unverified, team check against live Linear:
    1. Rate limit may arrive as GraphQL `RATELIMITED` error, not only HTTP 429 (`client.ts:119`).
    2. Nested `comments` without limit, 100 issues per page, may hit query complexity cap.
    3. If Linear re-renders description markdown, only normalizer is `trimLines`, so own write may echo back as change every pass.

**C. Missing**
1. Remote archive/delete never seen: `issues` query excludes archived, and no delete proposal exists (rule 8).
2. Normalizer versioning (rule 4) absent.
3. Status-to-`stateId` mapping lives only in backlog's raw mutation (`linear.ts:28-30,109`), not in shared client.

**D. Over-built**
1. `sending`/`uncertain`/`claim`/`recover`/`resolve` (`store.ts:253-305`): already slated for deletion. Delete now.
2. `updateMany` batching contradicts S5 "one activity per remote write".
3. `history` reader built before owner decides S13.

**E. Proceed to W1?** **No.** One fix slice first, not redesign:
1. Fix B1–B6.
2. Land B2 (`links`, `workstream.ids`, `missing-id` check).
3. Rerun read-only pilot against real Linear team.

**Top 5 changes**
1. Real atomic fence: fenced write in `plugins/runs/src/{journal,contracts,runs-plugin}.ts`; `packages/sync/src/store.ts` takes epoch.
2. Accepted-proposal lifecycle when remote moves: `packages/sync/src/{store,reconcile}.ts` plus test.
3. One status source: `#done`/`#open` folded in `plugins/workstream/src/recap.ts`, or marks dropped from `projection.ts`.
4. Fix fields and ids: `body` ignored or remote-owned, UUID as remote id, canceled not mapped to done. Files: `plugins/workstream/src/projection.ts`, `plugins/backlog/src/trackers/linear.ts`.
5. Plan guards: candidates removed from creates, duplicate ids, commit ancestry, missing-id for linked items. Files: `plugins/workstream/src/{plugin,check}.ts`, `packages/sync/src/store.ts`.

Verified: read code with `grep`/`sed`/`cat`, nothing run. Unverified: B2 and B5 found by reading code and tests only; B11 Linear API behavior.
```

#### GPT 6.2 Sol

```text
OUGABOUGA. **6/10, high confidence from source inspection. Hold W1 as proposed.** The typed operations, plugin-owned SQLite migrations, and reuse of `runs` fit the harness. Node-only is right for this slice. Live Linear behavior and end-to-end write recovery remain unverified. [PRINCIPLES.md](< PRINCIPLES.md>) · [deploy/src/worker-app.ts](<deploy/src/worker-app.ts:15>)

## SHOWCASE

1. **Run identity fixed. Writer fence still missing.** Fresh IDs and the partial unique index admit one live run per key in a shared database. Failed runs release the key and remain retryable, so retry can collide with a newer pass. `runs.lease` reads state. Takeover can interleave with the next SQL write or HTTP request. Recovery is pinned and capped. Activities replay by name, so rescanning can pair an old `write:<localId>` receipt with a replacement intent. [journal.ts](<plugins/runs/src/journal.ts:123>) · [runs-plugin.ts](<plugins/runs/src/runs-plugin.ts:815>) · [run-scope.ts](<plugins/runs/src/run-scope.ts:133>)

2. **Bootstrap improved. Archive remains unsafe.** One issue per item fixes the 182-item issue. The reported 74 ticked boxes block readiness. The pilot always passes `links: []`, so even title-match candidates remain creates. Missing IDs leave `ready` untouched, duplicate checks are skipped, and an unterminated front matter block can become `NotWork`. A dropped ID or misclassified file can therefore look like a deletion despite the `localComplete` guard. [plugin.ts](<plugins/workstream/src/plugin.ts:203>) · [markdown.ts](<plugins/workstream/src/markdown.ts:91>) · [check.ts](<plugins/workstream/src/check.ts:38>)

3. **Review fixes are partial.** Adoption pauses until promotion. Generation rejects a refreshed open proposal. Local-only edits leave its generation stale, and accepted rows resist refresh. Status marks solve the lander’s empty-diff problem, yet recap still folds trailers alone and `#open` can mask a later `Work-Done`. `vcs.new` moves a checkout. `integrations.enqueue` takes a thread workspace and can pin its source commit. The proposal-to-workspace-to-landing receipt is missing. [reconcile.ts](<packages/sync/src/reconcile.ts:94>) · [store.ts](<packages/sync/src/store.ts:195>) · [recap.ts](<plugins/workstream/src/recap.ts:137>) · [tooling/land/jj.ts](<tooling/land/jj.ts:279>) · [integration queue contract](<plugins/integration-queue/src/contracts.ts:278>)

4. **Linear’s 250 cap is gone.** The client walks pages and reads back UUID creates. The pilot still hardcodes completeness for GitHub’s capped reader. Linear fetches whole teams and histories, with no overlapping `updatedAt` window or atomic cursor checkpoint. Without CAS, a write can overwrite a concurrent edit. History gives only a description-change flag, and merging the whole write response into base can absorb an unrelated edit. Aliased batching is premature. Backlog’s comments and imports justify keeping its loop separate. [client.ts](<packages/linear/src/client.ts:42>) · [GitHub tracker](<plugins/backlog/src/trackers/github.ts:126>) · [backlog sync](<plugins/backlog/src/sync.ts:119>)

5. **Trigger opt-in needs enforcement.** Fires use creator-delegated automation. Only an approval at `triggers.admit` becomes a skip. Generic `StartRun` omits `exclusiveKey`, and `startOperation` checks grants. The pilot also accepts a secret alias and endpoint together, then sends the resolved credential to that endpoint. [pipeline.ts](<plugins/triggers/src/pipeline.ts:141>) · [run grant check](<plugins/runs/src/runs-plugin.ts:1796>) · [tracker input](<plugins/workstream/src/contracts.ts:149>)

## Five changes, in order

1. **Fence commits atomically.** Expose the drive’s own claim, enforce exclusivity on retry, and persist the frozen commit, intent and UUID. Apply journaled receipts idempotently. Retire the duplicate send loop. `plugins/runs/src/{journal,run-scope,runs-plugin}.ts`, `packages/sync/src/store.ts`.
2. **Make preview binding-aware.** Read real links without migrating. Validate stable IDs and archive only on confirmed removal from the bound trunk. `plugins/workstream/src/{plugin,check,markdown,repo}.ts`.
3. **Enforce authority at dispatch.** Resolve owner-configured bindings, persist the initiating actor, and route opted-in triggers through the guarded operation with durable approval. `plugins/workstream/src/{contracts,plugin}.ts`, `plugins/triggers/src/pipeline.ts`.
4. **Pin each reviewed edit.** Revalidate both values, use an isolated workspace and pinned landing, reopen failures, and unify status semantics. Publish through `notify.publish`. `packages/sync/src/{reconcile,store}.ts`, `plugins/workspace-jj/src/workspaces.ts`, `plugins/integration-queue/src/plugin.ts`.
5. **Start with capped, manually approved Linear creates and pull/propose.** Add windowed pulls and checkpoint page effects together. Defer updates, archives and batches. `packages/linear/src/client.ts`, `packages/sync/src/store.ts`, `plugins/workstream/src/plugin.ts`.
```

#### DeepSeek 4.1 Flash (`opencode run`)

````text
OUGABOUGA. Me read plan, me read code. Verdict: better, still one hole too many.

**SHOWCASE**

1. **Score: 6.5/10, confidence 0.6.** Up from 5.25. Real work landed; the lander path did not move at all. Snapshot can't re-run the pilot (no `plans/`), so the 182/74 numbers are ⚠ unverified, not contested.

2. **Earlier objections, checked one by one**

1. ✓ fresh run id + `exclusiveKey` — `plugins/runs/src/journal.ts:128-129`, `runs-plugin.ts:1396-1416`. But S6's row still says fixed run id `workstream.sync:<binding>`; stale.
2. ✓ status as ` #done`/` #open` line mark (`plugins/workstream/src/markdown.ts`, `projection.ts`), ⚠ no operation exists that makes that edit (see 4f).
3. ✓ ticked boxes → baseline + `ready:false` (`projection.ts` `baseline`, asserted `plugins/workstream/test/sync-plan.system.test.ts`).
4. ✗ "182 items" not fixed, reframed worse: one issue per checklist line still projects 182 creates, and `WorkProjection.local` ignores `audience: internal`. Internal plan tasks go to Linear.
5. ✓ dropped ids listed (`withoutId`); ✗ `workstream.ids` (B2) doesn't exist, so nothing can repair them.
6. ✓ malformed file → `localComplete:false`, no archive (`packages/sync/src/reconcile.ts`, test).
7. ✓ adopt/promote in core + store; ⚠ the pilot passes `links: []` (`plugins/workstream/src/plugin.ts`), so adopt/update/proposal paths are never exercised end-to-end.
8. ✓ stale decisions refused by `generation` (`store.ts` `decide`); minor silent no-op when the proposal is gone.
9. ✓ pagination, cursor-less page fails (`packages/linear/src/client.ts`); ⚠ no `updatedAt` window — every pass reads the whole team, comments and relations included.

3. **What still breaks**

a. **Remote absence is not detected.** `reconcile.ts` has no `remoteComplete` input; a linked entity missing from a *partial* pull plans an update. The test blesses it: "no remote read: push against base". Rule 8's "remote delete is a proposal" is unimplemented, and `PullPage.complete` is returned by the pilot and consumed by nobody.
```diff
- if (remote !== undefined && same(field, mine, theirs)) {
+ if (input.remoteComplete && remote === undefined && !link.archived)
+   proposals.push({ ...field, to: null, reason: 'remote-missing' })
```
b. **Activity-commit vs store-confirm gap.** S5 drops `sending`/`uncertain`. A crash after the activity commits but before `confirm` leaves a committed write with no re-run (`run-scope.ts` `lookup(name)`) and no operator queue. W1's stated test only covers crash *before* activity commit.
c. **The fence is prose.** `store.ts` methods take no epoch; `runs.lease` is read-only (`runs-plugin.ts:1419`), so a plugin does check-then-write — TOCTOU, not fencing. Also `runs.start` on a live key calls `kick`, and `kick` returns a stranded `running` run without resuming (`runs-plugin.ts:908-913`, `819`): a crashed pass blocks the binding until `runs.recover` while the caller reads it as success.
d. **Activity name `write:<localId>` collides** across rounds in one run; key by intent id.
e. **Status/archive need Linear workflow state ids.** `@notrecode/linear` `update` takes a raw `stateId`; the open→closed→state mapping lives in `plugins/backlog/src/trackers/linear.ts` — the plugin S9 excludes.
f. **S4 has no seam.** No operation creates a revision from an arbitrary work-file edit: `workspaces.snapshot` describes the *thread's current* change, and everything else is thread-scoped (`plugins/workspace-jj/src/contracts.ts`). "Queued for the lander" has no API — `tooling/land`/`tooling/land-queue` are fleet shell tools on branches.
g. **Candidate links match by title** (`projection.ts` `candidates`): duplicate "Tests"/"Docs" lines will offer wrong links, and `attach` makes one permanent.
h. **Over-built:** the outbox (`claim/retry/recover/resolve`) is written, tested, and slated for deletion by W1 (~100 lines + tests, `store.ts`). **Under-built:** no `workstream.sync`, no link-reading plan, no accept/reject ops, no inbox notice kind, no state mapping.

4. **Proceed? Yes — narrowed.** W1 create+pull only, `dryRun` default, after fixing 3a–3d (small, design-level). Defer W2 until a VCS operation can build a revision from a non-thread edit. Fix `plugins/workstream/README.md` (no `workstream.sync.plan` row).

**Five most valuable changes**
1. Add `remoteComplete`/remote-missing proposals — `packages/sync/src/{contracts,reconcile}.ts`, test.
2. Make confirm idempotent after activity commit; keep an operator-visible lost-confirm state — `packages/sync/src/store.ts`, `plugins/runs/src/run-scope.ts` usage.
3. Fenced write API (epoch in the same SQL statement) — `plugins/runs/src/{contracts,runs-plugin,journal}.ts`, `packages/sync/src/store.ts`.
4. Workflow-state resolution + create/pull-only write path — `packages/linear/src/client.ts`, `plugins/workstream/src/projection.ts`.
5. Filter projected items by audience and add `workstream.ids` before any write — `plugins/workstream/src/projection.ts`, `plugins/workstream/src/contracts.ts`.

**FEEDBACK NEEDED**
1. Accept an issue per checklist line, or one per plan with a checklist body? Current choice is 182 issues and title-keyed links.
2. Is W2 in scope at all before a VCS "create revision from edit" operation exists?
````

#### Mistral Vibe

```text
## Verdict

Revision 5.1 is a real improvement and is mostly sound for this codebase — except at its last hop. The engine core, the shared Linear client and the `runs` reuse hold up under inspection. The accept-a-proposal path (S4/W2) rests on a lander seam that does not exist here.

**Score: 7/10. Confidence: 0.75.** (Up from 5.25; the ceiling is the lander gap plus three unimplemented rules.)

## Earlier objections

| Objection | State | Evidence |
|---|---|---|
| Fixed run id | Closed | `exclusiveKey` + `runs_exclusive_live` partial index (`plugins/runs/src/journal.ts:128-129`), `runs.lease` (`contracts.ts:280`), `test/exclusive-start.test.ts` |
| Empty status revisions | Half | ` #done`/`#open` exists (`markdown.ts`), status wins in `projection.ts:statusOf` — but `recap.ts` never reads `item.status`, so the recap/changelog still calls that item open. Two sources of truth for "done" |
| Ticked boxes, no trailer | Closed | `projection.ts:baseline`, `ready:false`, asserted in `sync-plan.system.test.ts` (`aaaa0003`) |
| A 182-item issue | Inverted, worse | One issue per item now means 182 creates per pass from this repo alone; no scope knob, no per-pass bound, creates can't batch |
| Dropped ids | Closed | `withoutId` listed (`projection.ts`); `workstream.ids` still unwritten |
| Archive on malformed file | Closed | `localComplete` (`reconcile.ts`, `plugin.ts:208`), tests in both packages |
| Adopt-then-push | Closed | `promoted DEFAULT 0` (`store.ts:87`), `attach`/`promote`, `unpromoted`, tests |
| Stale decisions | Closed | generation check in `decide` + bump in `upsertProposal`, `store.test.ts` |
| 250-issue page | Closed | `allPages` fails on a cursor-less "more" page, 429 retry-after (`packages/linear/src/client.ts`) |

## Fit

- **Runs — strongest.** `activity(name, effect, { idempotencyKey })` (`plugins/runs/src/authoring.ts`), epoch fence, `recover`/`maxRedrives`, approvals, `runs.lease`. S5's decision to delete `claim`/`recover`/`resolve`/`retry` is correct (`packages/sync/src/store.ts:236-282` is duplicated machinery).
- **Triggers.** Verified: `pipeline.ts:322` settles `skipped` on `ApprovalRequired`, so S10's opt-in is the right call, not a preference.
- **Storage.** Prefixed tables, one transaction in `record`, `SqlClient` only. One line missing: `plugin.ts` migrates `./store.ts` only, never `syncMigrations`.
- **Tracker.** Real: backlog depends on `@notrecode/linear`; the pilot reads through `backlog.tracker.fetch` and fails helpfully. But `plugins/backlog/src/trackers/linear.ts` keeps its own three write documents, so "one concern, one system" covers reads only.
- **Lander/VCS — the hole.** Nothing among the 33 files in `plugins/workspace-jj/src` mentions `Work-*`, `Proposal:`, `Changelog:` or `workstream.check`, though `check.ts:6` claims the lander reports the same issues. `Work-Projection: ticks` has no producer. Landing is workspace/thread-scoped (`workspaces.integrate`, `landReady` need Auto + `checkedCommit`): there is no op that takes one revision, lands it, or refuses it back to `open`.

## What still breaks

- A parked sync run (`waitingApproval`, `paused`, `waiting`) still holds `workstream_sync:<binding>` — the index excludes only completed/failed/cancelled, and a parked run releases its lease but not its key. One approval stalls the binding.
- An `accepted` proposal that never lands blocks its field forever; there is no reopen.
- The pilot hardcodes `links: []` and `blocked: new Map()` (`plugin.ts:210`): it can only ever show creates, and re-offers already-linked issues as candidates. Rule 8's cursor is dead — `sync_state.cursor` is written by nothing; rule 4's normalizer version does not exist; `SyncReconcile.conflicts` has no caller and no test; `history`/`updateMany` are unexercised.
- No un-archive: re-adding a removed item pushes updates into its archived issue.
- Reading a whole team each pass, with every issue's comments in `issueFields`.

**Proceed to W1** (writes fenced through `runs.lease`) after wiring migrations, bounding creates per pass, and deciding the parked-key rule. **Not to W2** until the lander has a per-revision surface.

## 5 most valuable changes

1. Add `workspaces.landRevision` (change id, reason → landed/refused) and call `WorkstreamCheck.run` inside it — `plugins/workspace-jj/src/contracts.ts`, `landing.ts`; fixes `plugins/workstream/src/check.ts:6`.
2. Fold `item.status` into `statesAt`/`compute` and add a `status-without-trailer` check — `plugins/workstream/src/recap.ts`, `check.ts`.
3. Wire `syncMigrations('workstream')` and bound a pass (`maxCreatesPerPass`) — `plugins/workstream/src/plugin.ts`, `packages/sync/src/contracts.ts`.
4. Read links in the dry run; exclude linked ids from `candidates` — `plugins/workstream/src/plugin.ts`, `projection.ts`.
5. Add `normalizer_version` + a pull-cursor commit path, and a `conflicts` test — `packages/sync/src/store.ts`, `test/reconcile.test.ts`.
```

#### Outcome of blind round 4

| Seat               | Blind 1 (rev 2) | Blind 2 (rev 4) | Blind 3 (rev 5 + pilot) | Blind 4 (rev 5.1) |
| ------------------ | --------------- | --------------- | ----------------------- | ----------------- |
| Claude Opus 5.5    | 6               | 6               | 5                       | 6 (medium-high)   |
| GPT 6.2 Sol        | 5               | 6               | 5.5                     | 6 (high)          |
| DeepSeek 4.1 Flash | 4               | 5               | 4.5                     | 6.5 (0.6)         |
| Mistral Vibe       | 5               | 5               | 6                       | 7 (0.75)          |
| **Median**         | **5**           | **5.5**         | **5.25**                | **6.25**          |

Below 7: no write slice. All four agree that the fixed run id, the trailer-less ticks, the per-plan issue, the
archive on a malformed file, adopt-then-push, stale decisions and the 250-issue page are closed. What they still
object to, checked on the tree:

1. ✓ **The fence is check-then-write**: `runs.lease` is a query, so a consumer's write is not fenced in the same SQL
   statement as the journal's (`WHERE epoch = ?`). (all four)
2. ✓ **An accepted proposal never reopens**: `upsertProposal` refreshes only `open` rows (`packages/sync/src/store.ts:207`).
   (Opus, Sol, Vibe)
3. ✓ **Two sources for status**: projection reads ` #done`/` #open`, while recap and changelog fold trailers only
   (`plugins/workstream/src/recap.ts`). (Opus, Sol, Vibe)
4. ✓ **A parked pass holds its exclusive key**: the index frees the key only on completed/failed/cancelled
   (`plugins/runs/src/journal.ts:129`). (Opus, Vibe)
5. ✓ **No lander seam for one reviewed edit**: no operation builds and lands a revision outside a thread workspace, so
   W2's accept path has nothing to call. (Vibe, Flash, Sol)
6. ✓ **The pilot never reads links** (`plugin.ts` passes `links: []`), so a title-matched candidate is also planned as a
   create; `body` is local-owned but generated; the remote id is the mutable identifier, not Linear's UUID
   (`plugins/backlog/src/trackers/linear.ts:36`); `audience: internal` items are projected. (Opus, Sol, Flash)
7. ✓ **Remote absence is never seen**: no `remoteComplete`, no remote-delete proposal. (Flash)
8. ⚠ Not traced: `kick` returning a stranded `running` run on a live key (`runs-plugin.ts:908-913` does return
   `running` rows unchanged; whether recovery picks it up promptly was not checked); Linear's rate limit as a GraphQL
   error; query complexity with nested comments.

### 9.16 Blind round 5 verbatim (revision 5.2)

Same seats and snapshot; the prompt pasted revisions 5, 5.1 and 5.2 and the pilot rerun (the only plan file is marked `audience: internal`, so 182 items internal, 0 creates). Revision 5.2 as pasted:

```text
Revision 5.2 (changes after the fourth outside read; each landed with a failing-first test, in the snapshot unless marked plan-only):

1. Atomic fence: `runs.fence { runId, epoch } → { held }` is one conditional write (`UPDATE runs … WHERE run_id = ? AND epoch = ? RETURNING`); a test races two writers holding the stale and the current epoch and exactly the current one wins. `runs.lease` reads the epoch a drive holds. A sync pass calls `runs.fence` before each write to its own tables and writes nothing when `held` is false.
2. A parked pass frees its key: the exclusive key now binds only `queued` and `running` runs (migration 010), so one pass waiting on an approval or paused never blocks its binding; a run being driven still answers a second start.
3. An accepted proposal reopens: when the tracker moves the field again before the work-file edit lands, the proposal goes back to `open` with the new value, a new generation and no decision.
4. One status source: `statesAt` and the recap's `compute` both fold a line's ` #done` / ` #open` over the trailers, and the projection reads `statesAt`; a test checks that the recap, the changelog and the projection agree.
5. Remote absence: the reconcile takes `remoteComplete`; a promoted, unarchived link whose issue a complete read no longer holds is listed in `remoteMissing` for a person and nothing is pushed to it. A partial read still says nothing about absence.
6. Pilot: reads the links and waiting proposals a sync recorded for the binding (without migrating anything), so a linked item is adopted, updated or reported missing and never also a create or a candidate; issues are keyed by Linear's UUID (the backlog's tracker issue now carries it), the identifier shown beside it; items marked `#internal` on the line, file or workstream are never projected.
7. Plan-only (W2's backend, not built): accepting a proposal calls a lander operation `landing.submit { change, reason }` that enqueues ONE reviewed revision (built in a scratch jj workspace off `trunk()`, the one-line work-file edit, `Proposal: <id>` trailer) on the fleet's landing queue `landq` (`tooling/land-queue/landq.sh enqueue`), and `landing.status { seq }` maps landq's ledger states (`queued | running | pushed | refused | cancelled`) back: `pushed` → the proposal waits for a scanned commit to hold the value, `refused` / `cancelled` → the proposal reopens with landq's reason. No thread or thread workspace is involved.
```

#### Claude Opus 5.5

```text
OUGABOUGA. Me read sync core, runs fence, pilot, lander. Verdict below.

## SHOWCASE

**Score: 6.5/10. Confidence: medium-high.** Every claim below comes from reading the code; nothing was run.

**A. Did 5.2 close the fourth review's nine objections?**

1. ⚠ **Check-then-write fence: not closed.** `runs.fence` is now one atomic statement (`plugins/runs/src/journal.ts:337-341`), but that only makes the *check* atomic. The sync then writes its own tables in a separate kernel call and transaction (`packages/sync/src/store.ts` `record` takes no epoch). So a recovery can claim the run between the fence and the write, and the stale writer still writes. The test only races two fence calls against each other (`exclusive-start.test.ts:97`); it never races fence → claim → write. Also, fence answers `held: true` for a run that is `waiting`, because it never checks state.
2. ✓ **Accepted proposals reopen.** `upsertProposal` resets the row to `open`, bumps the generation and clears the decision (`store.ts`). Gap: a landing already in flight is not cancelled, so the old value can still land.
3. ✓ **One status source.** `statesAt` lets a line's `#done`/`#open` win over trailers (`recap.ts:184-196`), and the projection reads it.
4. ⚠ **Parked pass holding its key: closed, but it opens a new hole.** Migration 010 now holds the key only for `queued`/`running` runs. If a parked pass resumes while a newer pass for the same binding is driven, `saveSnapshot` sets it back to `running` and hits the unique index `runs_exclusive_driven`. Nothing tests that. The resumed pass would also carry an old plan.
5. ✗ **Lander seam: plan-only, and pointed at the wrong target.** W2 calls `tooling/land-queue/landq.sh`, the fleet's own dev shell script with a TSV ledger. A fork's installations won't have it. The product already has an operation-based lander, `integration-queue` (`integrations.enqueue/cancel/watch` with an `expectedSourceCommit` pin), but it only takes threads. Pointing at landq breaks "one concern, one system" and "everything is an operation".
6. ✓ **Pilot reads links.** `recordedSync` reads them without migrating anything (`plugins/workstream/src/plugin.ts`).
7. ⚠ **Mutable remote ids: mostly closed.** `remoteIdOf = issue.id ?? issue.key` (`projection.ts`): `id` is optional, so a reader that omits it silently falls back to the mutable `ENG-123` key.
8. ⚠ **Internal items projected: closed, but by reusing the changelog's `audience` key.** Internal items drop out of `local`. So marking a promoted item, file or workstream `internal` makes the reconcile plan an **archive** of its Linear issue (`reconcile.ts` archive loop, with `localComplete` true). A changelog-audience edit should never archive a tracker issue.
9. ⚠ **Remote absence: closed in the core.** But the pilot hardcodes `readComplete = true` (`plugin.ts`) based on a comment, instead of the seam returning whether the read was complete. That goes against the "unknown is not absent" principle.

**B. Fit with this codebase**

1. ✓ **Fits well:**
   - storage: prefixed migrations, `SqlClient` only;
   - kernel: everything goes through operations; the tracker is read through `backlog.tracker.fetch`;
   - runs: key, lease and activity primitives exist and are tested;
   - tracker: one client, `packages/linear`.
2. ⚠ **Run replay risk for W1.** `activity` returns the journaled result by *name* (`run-scope.ts`). If a redriven sync run re-reads jj and the tracker outside an activity, the new plan can differ from the first one, and `write:<localId>` returns the result of a write from the old plan. The read and the plan must themselves be one journaled activity.
3. ⚠ **Coalescing clashes with S5.** `enqueue` rewrites a `pending` intent's patch under the same idempotency key. Once `sending` is gone, that rewrite can race a redrive of the same key. Level-triggering mostly heals it; it still needs a test.

**C. Over-built or dead**

1. `body` is owned by the repo, but S4 only maps title and status back to a line. A tracker edit to the body can only be rejected.
2. `labels` are tracker-owned and "applied", but there is no local copy for them to apply to; only `base` stores them.
3. Every pass reads the whole team (`client.ts:59`, no `updatedAt` window), despite rule 8's incremental pull. Fine at this size; just stop claiming it.
4. The pilot result proves very little. All 182 items are internal, so it projected nothing: 0 creates. The plan has never been shown on a non-internal set of work files.

**D. Proceed to W1?** Yes, but only for creates and pulls, and only with these gates:
1. the epoch check lives inside the write itself;
2. the plan is journaled as an activity;
3. a test covers the resume collision;
4. no archives until item 8 is fixed.

**Top 5 changes**

1. Fence inside the write. Give the sync its own fencing token: store the epoch in `<p>_sync_state` and make `record`/`confirm` conditional on it (`... WHERE epoch <= ?`), or take the epoch inside the same transaction. Add a test that races fence → claim → write. Files: `packages/sync/src/store.ts`, `plugins/runs/src/journal.ts`, `plugins/runs/test/exclusive-start.test.ts`.
2. Handle a parked pass resuming while its key is held: cancel it as superseded or re-plan it, and add a test. Files: `plugins/runs/src/runs-plugin.ts` (`advance`), `journal.ts` `saveSnapshot`.
3. Land accepted edits through `integration-queue`, not `landq.sh`: add a non-thread source (a change id plus the pinned commit), and cancel the entry when its proposal reopens. Files: `plugins/integration-queue/src/contracts.ts`, `plugin.ts`, `plugins/workstream/src/plugin.ts`.
4. Separate tracker scope from changelog audience: add an explicit key such as `tracker: off`. An item leaving tracker scope goes to `remoteMissing`-style review, never to archive. Make `TrackerIssue.id` required. Files: `plugins/workstream/src/markdown.ts`, `projection.ts`, `packages/sync/src/reconcile.ts`.
5. Journal the read and the plan as one activity, and have the tracker seam return `complete` instead of the pilot hardcoding it. Files: `plugins/workstream/src/plugin.ts`, `plugins/backlog/src/trackers/linear.ts`, `packages/linear/src/client.ts`.

## FEEDBACK NEEDED

1. S13 is still the owner's call: should the sync update existing Linear issues automatically, given Linear has no compare-and-set? That decides whether W1 stays create-and-pull only.
2. Is `integration-queue` (off by default) acceptable as W2's required dependency, or should accepting a proposal fall back to "revision built, a person lands it"?
```

#### GPT 6.2 Sol

```text
OUGABOUGA

## SHOWCASE

**5.5/10. High confidence in the source review. Hold W1, including create/pull.** ✓ Verified by `rg` and source reads. ⚠ Runtime and live Linear behavior unverified.

1. ✓ **The architecture fits.** Reconcile at a resolved commit, use consumer-owned SQLite migrations, and reuse typed operations and the Linear client. Node-first is sensible. Backlog’s timestamp, comment and import loop should stay separate. [PRINCIPLES.md](<PRINCIPLES.md:13>), [sync store](<packages/sync/src/store.ts:23>), [backlog sync](<plugins/backlog/src/sync.ts:82>)
2. ✓ **The fence objection stands.** A gets `held: true`, B takes the claim, A commits its sync rows. The conditional update guards only the `runs` row. `runs.lease` reports the latest epoch, and the fence test accepts that epoch on a parked run. Parking frees the key, but wake or retry can hit the unique index when a newer pass owns it. [journal.ts](<plugins/runs/src/journal.ts:337>), [fence test](<plugins/runs/test/exclusive-start.test.ts:96>), [runs-plugin.ts](<plugins/runs/src/runs-plugin.ts:853>)
3. ✓ **Activities replay results by name.** `write:<localId>` can return an old result for a replaced intent. Linear’s UUID read-back helps only if the UUID survives the crash and the next pass. Runs can own retries, but the store still needs immutable dispatched inputs and confirmation tied to that intent. Cursor commits and normalizer versioning are missing. [run-scope.ts](<plugins/runs/src/run-scope.ts:139>), [store.ts](<packages/sync/src/store.ts:219>)
4. ✓ **Pilot reads saved links. Linear UUIDs fix issue identity.** The supplied pilot excluded all 182 items, so `ready: true` exercised no eligible work. Changelog audience now controls export, and hiding a linked item makes it an archive candidate. Binding omits project and tracker account. `remoteMissing` exists, but completeness is hardcoded even for GitHub’s 500-issue cap. Linear issues can also move out of the team. [pilot](<plugins/workstream/src/plugin.ts:243>), [projection](<plugins/workstream/src/projection.ts:53>), [reconcile](<packages/sync/src/reconcile.ts:134>), [GitHub tracker](<plugins/backlog/src/trackers/github.ts:121>)
5. ✓ **Status agrees for valid items. Proposal recovery is partial.** Line marks win over trailers, including later `Work-Done`. A newer remote value can reopen an accepted proposal, but its old edit can still land. `landing.submit/status` are plan-only. Fleet `landq` takes a pushed branch. Native `integrations.enqueue` pins reviewed commits and requires a thread. [recap.ts](<plugins/workstream/src/recap.ts:139>), [proposal store](<packages/sync/src/store.ts:195>), [landq.sh](<tooling/land-queue/landq.sh:62>), [integration contract](<plugins/integration-queue/src/contracts.ts:278>)
6. ✓ **Automation needs explicit wiring.** `StartRun` supplies no exclusive key. An approval refusal skips at `triggers.admit`. An approval error inside the action does not park it. Aliased updates are premature. Linear lacks compare-and-set, and description history records only that it changed. [trigger pipeline](<plugins/triggers/src/pipeline.ts:141>), [Linear client](<packages/linear/src/client.ts:42>)

### Five changes, in order

1. Fence each sync transaction with the actual drive claim. Make resume reacquire the binding key or retire the stale pass. `runs/src/{journal,runs-plugin}.ts`, `sync/src/store.ts`.
2. Freeze create payload and UUID before dispatch. Key activities by intent generation. Reconcile lost replies and confirm idempotently. `sync/src/store.ts`, `workstream/src/plugin.ts`, `linear/src/client.ts`.
3. Configure repo/account/team bindings and explicit export eligibility. Pilot nonempty create, adopt and pull cases. Carry actual read completeness and resolve candidate links before creating. `workstream/src/{contracts,plugin,projection}.ts`, `backlog/src/contracts.ts`.
4. Route manual Linear creates and pulls through guarded operations. Preserve authorization on recovery. Defer triggers, updates and archives. `workstream/src/{contracts,plugin}.ts`, `runs/src/runs-plugin.ts`, `triggers/src/pipeline.ts`.
5. Add a typed single-change landing seam. Persist the reviewed commit, proposal generation and queue receipt. Revalidate before landing so superseded edits cannot land. `integration-queue/src/{contracts,plugin}.ts`, `workstream/src/plugin.ts`, `sync/src/store.ts`.
```

#### DeepSeek 4.1 Flash (`opencode run`)

```text
OUGABOUGA

**SHOWCASE**

1. ⚠ **Verdict: sound direction, not yet sound for W1 as written.** Fit with storage/runs/reconcile is good; the remaining defects are seams, not architecture. **6.5/10, confidence 75%.**

2. ✓ **5.2 closed 6 of the 9 fourth-review objections:** accepted proposals reopen (`packages/sync/src/store.ts` `upsertProposal`, test `store.test.ts`); one status source (`recap.ts` `statesAt`, `projection.ts` `statusOf`, test `recap.test.ts:235`); pilot reads links (`plugin.ts` `recordedSync`, `sync-plan.system.test.ts:171`); UUID remote ids (`TrackerIssue.id`, `remoteIdOf`); internal items excluded (`projection.ts` `isInternal`); remote absence reported (`reconcile.ts` `remoteMissing`).

3. ⚠ **Fence partly closed, still a check-then-write.** `plugins/runs/src/journal.ts:337` makes `runs.fence` atomic against another fence, but `packages/sync/src/store.ts` has no fence parameter; `record`/`confirm`/`decide`/`promote` write later, in their own transactions. Race: fence true → another claim bumps epoch → stale pass writes. Passing `{runId, epoch}` into every store write and doing the fence in the same `withTransaction` would close it.

4. ⚠ **Parked-key fix creates cross-run concurrency.** Migration 010 (`journal.ts:129`) binds the key only to `queued|running`; test `exclusive-start.test.ts` proves a parked pass frees it. But resume does not check the key, and 5.1 uses a fresh run id per pass. A parked pass can resume while a newer pass drives the same binding; each fences only its own run id. Fix: deterministic `workstream.sync:<binding>` id or a binding lock checked on resume.

5. ✓ **Triggers contradict S10.** `plugins/triggers/src/pipeline.ts:322` turns `ApprovalRequired` into `skipped`, not approval. An opt-in trigger would silently skip its write, not “go through the same approvals.” Make the trigger action wait explicitly, or drop that claim.

6. ⚠ **Pulls are not cursor/window shaped.** `packages/linear/src/client.ts` `issues` queries the whole team with no `updatedAt` filter; `packages/sync/src/store.ts` creates `cursor` but never reads/writes it. W1 “pulls first” either full-reads every pass or breaks rule 8. Add a Linear `updatedAt` window and store cursor methods.

7. ⚠ **Creates lack a mapping seam.** `linearDocuments.create` needs `teamId`; `LinearIssueInput` state needs a workflow-state id. Workstream config has only `team: "ENG"` (`workstream/src/contracts.ts` `Tracker`). No team-key→team-id or state lookup exists in `packages/linear`/`backlog/trackers/linear.ts`. A W1 create of a `done` item cannot work yet.

8. ⚠ **Body proposals cannot land.** `projection.ts` `workOwnership` makes `body` local-owned, but `body` is generated (`${file.title} (${path}) ^id`) and S4 only accepts title/checklist/status edits. A tracker description edit opens a proposal with no accepting edit. Make `body` remote/ignored, or define acceptance.

9. ⚠ **No lander seam; landq is a second lander.** `landing.submit`/`landing.status` are plan-only; no code. Proposed `tooling/land-queue/landq.sh enqueue` bypasses `plugins/workspace-jj`’s `workspaces.integrate` (`contracts.ts:454`) and adds fleet-host/path coupling. This is the over-built part and violates “one concern, one system.”

10. ⚠ **Tables not wired.** `plugins/workstream/src/plugin.ts` migrates only `./store.ts` thread links; `syncMigrations` runs only in tests. W1 must append `syncMigrations({prefix:'workstream'})`; pilot correctly avoids migrating.

11. **Should they proceed to W1?** Conditional yes: creates-only is safe after items 3, 4, 6, 7, 10; exclude updates/archives (S13 open). Do not build W2 on landq.

**Five most valuable changes**

1. Bind the fence to every sync-table write in one transaction; add a binding-level guard against resumed parked passes. Files: `packages/sync/src/store.ts`, `plugins/workstream/src/plugin.ts`, `plugins/runs/src/journal.ts`.
2. Add a durable cursor and `updatedAt` window to pulls. Files: `packages/linear/src/client.ts`, `packages/sync/src/store.ts`, `packages/sync/src/contracts.ts`.
3. Add team-key→team-id and state-id resolution for creates. Files: `packages/linear/src/client.ts`, `plugins/backlog/src/trackers/linear.ts`, `plugins/workstream/src/projection.ts`.
4. Fix field ownership for generated `body` and test it. Files: `plugins/workstream/src/projection.ts`, `plugins/workstream/test/projection.test.ts`, `packages/sync/test/reconcile.test.ts`.
5. Replace landq with one lander operation (or make it an operation with no host assumptions). Files: `plugins/workspace-jj/src/contracts.ts`, `plugins/workspace-jj/src/plugin.ts`, delete the `tooling/land-queue/landq.sh` dependency from workstream.

Nothing else — all good.
```

#### Mistral Vibe

```text
## Verdict

The engine core is the best part of this repo; the seams it claims to land on are thinner than the plan says. **6/10** fit for this codebase (confidence: high on the file-level facts below, medium on runtime behaviour — nothing was executed).

## Did 5.2 close the fourth review?

| Objection | Status |
|---|---|
| Check-then-write fence | **Half.** `journal.ts:337-345` is one `UPDATE … WHERE run_id=? AND epoch=? RETURNING`. But `held:true` is advisory: the engine's own `<p>_sync_*` write is a separate statement on a separate connection, with no epoch predicate. It also has no state/lease predicate, so it stays true after completion or a lapsed lease, and every `claim`/`recover`/`retry` bumps epoch silently. |
| Accepted proposals never reopen | **Closed.** `store.ts` `upsertProposal`: `state='open', generation+1, decided_by=NULL`. |
| Two status sources | **Not closed.** `recap.ts:184` `statesAt` and `recap.ts:120` `compute` still fold separately (`:139-141`), and disagree on duplicate ids (`placeAll` first-wins vs last-wins). `test/recap.test.ts:233` covers one plan, not that. |
| Parked pass holds key | **Closed** (migration 010), new hazard: a parked pass resuming while another holds the key violates the partial index inside `saveSnapshot` → `JournalError`, not a typed conflict. |
| No lander seam | **Open.** No `landing.*` operation exists. `landq.sh` is bash over ssh, keyed by *branch*, six states, `detail` truncated at 300 chars; nothing parses `Proposal:`. `plugins/integration-queue` (`integrations.enqueue/list/cancel/watch`, with a run kind and gates) already is this queue — 5.2 #7 proposes a third vocabulary over the word "landing". |
| Pilot never read links | **Still true in production.** `plugin.ts:168` migrates only `001-workstream-thread-links` (`store.ts:11-25`); `syncMigrations` is called in tests only. `recordedSync` (`plugin.ts:208-213`) probes `sqlite_master`, finds nothing, always returns empty. |
| Mutable remote ids | **Narrowed.** `projection.ts:99` `issue.id ?? issue.key`, with `id` optional (`:17`). `linear.ts:36` does supply the UUID. |
| Internal items projected | **Closed by overloading `audience`**, which the changelog also owns: `projection.ts:52-56` vs `recap.ts:116` (default `internal`). |
| Remote absence unseen | **Closed in reconcile**, undone at `plugin.ts:248` (`const readComplete = true`) and `:273` (`ready` ignores `remoteMissing`, proposals). |

## What still breaks

- **No approvals on tracker writes.** `backlog/src/sync.ts`, `workstream/src/plugin.ts`, `trackers/linear.ts` contain no admit guard. S10's "the run's writes go through the same approvals" is unbacked. A trigger is `automation`, exempt list is `['human']`, so `ApprovalRequired` is caught and becomes `skipped` (`triggers/src/pipeline.ts:316-323`) — an enabled trigger silently no-ops, or, unguarded, writes to Linear unattended. "Off by default" is unrepresentable (`triggers-builtin.ts`, no per-operation key).
- **No pull path.** `cursor` is declared in `store.ts` and never written; no page-commit, no overlapping window. "Pulls first" has no machinery.
- **`store.ts` has one test** (prefix refusal). `claim`, `confirm`, `decide`, `record` are untested; `recover` marks every `sending` row across the binding `uncertain` with no owner filter, so a second process jams a live send.
- **Binding key drops the repo root** (`plugin.ts:249`): two repos on one team share one link set of 8-char ids.
- **`labels: 'remote'` has no destination** (`projection.ts:12`); base advances, the work file never shows it.
- **W1/W2 ordering**: W1 emits proposals, accept is W2, W2's backend doesn't exist. Dead accept buttons.
- **The pilot is vacuous**: `audience: internal` on the only file → 182 items, 0 creates, `ready: true`. That is the gate before writes.

**Over-built:** `sending`/`uncertain`/`claim`/`recover`/`resolve` still ship in `packages/sync` alongside the planned activities — two mechanisms, one concern.

## Proceed to W1?

No. `packages/sync`'s reconcile deserves the trust; the write slice would land on a fence that isn't exclusion, a trigger path that contradicts approvals, and an accept path that doesn't exist.

## Five most valuable changes

1. Install `syncMigrations` and assert the tables exist — `plugins/workstream/src/plugin.ts:168`, `plugins/workstream/src/store.ts`.
2. Make the fence binding, not advisory: epoch in each `_sync_*` write, or fence+write in one transaction; add the missing store tests — `packages/sync/src/store.ts`, `plugins/runs/src/journal.ts`.
3. One status function: `compute` calls `statesAt`, duplicate-id order fixed — `plugins/workstream/src/recap.ts`.
4. Land through `integrations.enqueue`, not a landq adapter, and move accept before W1 — `plugins/workstream/src/contracts.ts`, `plugins/integration-queue`.
5. Adapter-reported completeness plus an admit guard on tracker writes — `plugins/workstream/src/plugin.ts`, `packages/linear/src/client.ts`.
```

#### Outcome of blind round 5

| Seat               | Blind 1 | Blind 2 | Blind 3  | Blind 4  | Blind 5 (rev 5.2) |
| ------------------ | ------- | ------- | -------- | -------- | ----------------- |
| Claude Opus 5.5    | 6       | 6       | 5        | 6        | 6.5 (medium-high) |
| GPT 6.2 Sol        | 5       | 6       | 5.5      | 6        | 5.5 (high)        |
| DeepSeek 4.1 Flash | 4       | 5       | 4.5      | 6.5      | 6.5 (0.75)        |
| Mistral Vibe       | 5       | 5       | 6        | 7        | 6 (high)          |
| **Median**         | **5**   | **5.5** | **5.25** | **6.25** | **6.25**          |

Below 7: no write slice. Closed, by all or most seats: accepted proposals reopen, one status source, links read,
UUID ids, remote absence in the core. Still open, checked on the tree:

1. ✓ **The fence guards only the runs row** (all four): `runs.fence` is atomic, but the sync tables are written in a
   later statement, so a claim between fence and write lets a stale pass write; it also answers `held` for a parked run.
   The fix every seat names: the epoch inside each sync-table write (or fence and write in one transaction).
2. ✓ **A resumed parked pass can collide** with a newer pass on the unique index (`runs_exclusive_driven`,
   `journal.ts:138`) and fail as a journal error. (all four)
3. ✓ **landq is the wrong backend for W2** (all four): it is the fleet's own shell tooling, keyed by branch; the
   product already has `integration-queue` (`integrations.enqueue`, pinned source commit), which only lacks a non-thread
   source. S27's backend was the lead's instruction; the seats unanimously prefer extending `integration-queue`.
4. ✓ **`audience` is overloaded** (Opus, Sol, Vibe): it is the changelog's key; reusing it for export means marking a
   linked item internal plans an archive, and the only real plan file is internal, so the pilot proved nothing. An
   explicit export key, and leaving scope as a review item, never an archive.
5. ✓ **Completeness is hardcoded** (`readComplete = true`, `plugin.ts:248`), though GitHub's reader is capped
   (`github.ts:132`); the seam must return it. (Opus, Vibe, Sol)
6. ✓ Smaller: `body` local-owned but generated, `labels` remote-owned with no destination, no pull cursor/window, no
   team-key → team-id or state-id resolution for creates, `syncMigrations` not installed by the plugin, triggers turn
   `ApprovalRequired` into `skipped`, activities replay by name (`write:<localId>` needs the intent generation).
7. ✗ Vibe: "`store.ts` has one test" — `packages/sync/test/store.test.ts` has 10 (the snapshot read was wrong).

### 9.17 Blind round 6 verbatim (revision 5.3, fixture pilot)

Same seats and snapshot; the prompt pasted revisions 5 to 5.3 and the dry run on a fixture repository whose workstream says `sync: linear` (4 creates, 1 update, 1 proposal, 1 missing, 1 left scope, 1 candidate, 1 baseline entry, nothing written). Revision 5.3 and the pilot output as pasted:

````text
Revision 5.3 (changes after the fifth outside read; each landed with a failing-first test, in the snapshot unless marked plan-only):

1. Fence inside the write: `record` and `confirm` (packages/sync/src/store.ts) take the writer's guard — for a sync pass, `runs.fence { runId, epoch }` — and answer it inside their own transaction before any row; a false answer fails "superseded", records nothing and rolls the guard back with it (test: a guard that writes a probe row and answers false leaves neither the probe nor any intent).
2. A woken parked pass whose exclusive key a newer pass now holds is cancelled right after its claim, with a reason naming the newer run (test: signal a parked pass while a newer one is driven → cancelled "superseded by pass-2", the newer completes).
3. Completeness from the seam: `backlog.tracker.fetch` answers `{ issues, complete }`; Linear is complete when every page was read and no label narrowed it; GitHub reads up to 10 000 issues through `gh`'s own paging, asks for one more to know whether it stopped short, and a label filter makes it incomplete. The dry run passes it to the reconcile's `remoteComplete`.
4. Installed and resolved: the workstream plugin installs the sync tables; `@notrecode/linear` resolves a team key to its id and workflow states and maps done → a completed state, open → unstarted/started/backlog (never canceled); `issues({ team, updatedSince })` reads only what changed since the cursor; the store keeps the pull cursor in the same transaction as the page's effects; an intent has a generation (bumped when a newer scan replaces its patch) and its send activity is named `write:<localId>:<generation>`.
5. Export is its own key: `sync: linear` in a work file's front matter (a plan or phase inherits its workstream's). `audience` stays the changelog's. A linked item whose file stops saying `sync:` is listed in `leftScope` for a person, never archived. The issue body is a create-owned field: written on create, then the tracker's (applied, never pushed or proposed). Labels are out of scope. The dry run is not `ready` while a title-matched tracker issue waits to be linked or refused.
6. Plan-only (W2, not built): accepting a proposal lands through `integration-queue` with a new non-thread source `{ _tag: 'Revision', change, expectedSourceCommit }`: one revision built off `trunk()` (the one-line edit, `Proposal: <id>` trailer), enqueued pinned, followed by `integrations.watch`; refused/cancelled reopens the proposal with the reason; a proposal reopened by a newer tracker value cancels its queued entry. `landq` (fleet tooling) is no longer the backend.

Pilot output (`workstream.sync.plan`, read-only, in the snapshot) on a fixture repository (the maintainers' own plan files are not marked for sync): workstream `Web parity` says `sync: linear`; plan `Files panel` (audience: internal, inherits sync) has 7 items; a second workstream without `sync:` holds one item that a link still points at. A recorded Linear team answers 4 issues; four links are seeded as if an earlier sync had run. Result (verbatim, abridged):
```json
{
 "read": {
  "issues": 4,
  "complete": true
 },
 "ready": false,
 "notExported": 1,
 "creates": [
  [
   "aaaa0001",
   "Highlight",
   "open"
  ],
  [
   "aaaa0004",
   "Ticked by hand",
   "open"
  ],
  [
   "aaaa0006",
   "Run",
   "done"
  ],
  [
   "aaaa0007",
   "Preview",
   "done"
  ]
 ],
 "updates": [
  {
   "localId": "aaaa0002",
   "remoteId": "uuid-2",
   "patch": {
    "title": "Edit lines"
   },
   "expectedBase": {
    "title": "Edit"
   }
  }
 ],
 "proposals": [
  {
   "localId": "aaaa0003",
   "remoteId": "uuid-3",
   "field": "title",
   "from": "Search",
   "to": "Search files",
   "remoteVersion": "2026-12-07T09:00:00.000Z"
  }
 ],
 "remoteMissing": [
  {
   "localId": "aaaa0005",
   "remoteId": "uuid-5"
  }
 ],
 "leftScope": [
  {
   "localId": "dddd0001",
   "remoteId": "uuid-d"
  }
 ],
 "archives": [],
 "candidates": [
  {
   "localId": "aaaa0001",
   "remoteId": "uuid-9",
   "identifier": "ENG-9",
   "title": "Highlight"
  }
 ],
 "baseline": [
  [
   "aaaa0004",
   "Ticked by hand"
  ]
 ]
}
```
Nothing was written.
````

#### Claude Opus 5.5

```text
OUGABOUGA

**SHOWCASE**

**A. Did 5.3 close the fifth review's objections?**

1. ✓ **Fence inside the write, but the epoch it checks can be wrong.** `record` and `confirm` now check the guard inside their own transaction (`packages/sync/src/store.ts:141,256,310`). Two problems remain:
   1. The run body has no way to learn which epoch its own drive holds. `RunScopeShape` exposes `runId` but no epoch (`plugins/runs/src/run-scope.ts:25-92`). `runs.lease` returns the epoch currently stored in the database (`plugins/runs/src/runs-plugin.ts:1438`). So a drive that has been superseded, then re-reads the lease, gets the new epoch and passes the fence.
   2. The test's guard is plain SQL on the same client (`packages/sync/test/store.test.ts:261`). Nothing tests calling `runs.fence` through the kernel from inside the sync transaction on one SQLite connection. That call could deadlock, or run outside the transaction.
2. ✓ **Resumed parked pass:** it is cancelled with "superseded by <newer run>" (`runs-plugin.ts:841-848`).
3. ⚠ **Landing:** `landq` is gone, but the new path through `integration-queue` exists only on paper, and the queue only handles threads. `integrations.enqueue` requires `thread`, and the pin conflict is per thread (`plugins/integration-queue/src/contracts.ts:150-165,276-287`). A `Revision` source means reshaping a core component.
4. ✓ **Export key:** export uses its own `sync:` key, and an item that leaves scope goes to `leftScope` instead of being archived (`plugins/workstream/src/projection.ts:58`, `packages/sync/src/reconcile.ts:535`).
5. ✓ **Completeness** now comes from the seam (`plugins/backlog/src/contracts.ts:628`).
6. ⚠ **Smaller gaps, partly closed:**
   1. ✓ Tables installed (`plugins/workstream/src/plugin.ts:168`), team and state ids resolved, body owned by create, labels ignored.
   2. ⚠ The cursor is not wired in. `backlog.tracker.fetch` has no `updatedSince` input, so the workstream plugin cannot ask for an incremental read.
   3. ⚠ An intent's generation restarts at 1 on every new outbox row (`store.ts:94`). That is fine across passes; within one run, two intents for the same item would get the same activity name.

**B. What would still break**

1. **A cancelled Linear issue reads as done.** The backlog maps `canceled` to `closed` (`plugins/backlog/src/trackers/linear.ts:33,41`), and the projection maps `closed` to `done` (`projection.ts:112`). A "won't do" becomes a "done" proposal, and accepting it puts the item in the changelog as shipped.
2. **A redrive plans again.** A redrive re-reads `trunk()` and the tracker and re-runs the plan; `record` and `confirm` are not activities. Take a crash after `write:x:1` commits but before `confirm`:
   1. The new plan bumps the generation, so `write:x:2` sends again with the same key. Linear has no idempotency on updates.
   2. Because `confirm` never ran, our own value looks like a tracker edit, and the reconcile opens a proposal against our own write.
   3. Also unchecked: what `runs.replay` does to these non-activity table writes.
3. **`confirm` still depends on the old outbox model.** It only acts on a row in state `sending` (`store.ts:312`), and only the old `claim` sets that state. `claim`, `retry`, `recover`, `resolve`, `decide`, `promote` and `attach` all write without the fence.
4. **There is no write seam.** `backlog.tracker.push` only knows `Comment` and `SetState` (`plugins/backlog/src/contracts.ts:640-650`): no create with a client id, no title patch. The design doesn't say whether the workstream plugin gets new seam operations or imports `@notrecode/linear` with its own credentials.
5. **The binding is keyed on the team key.** It is `linear:<team key>` (`plugin.ts:245`), and a team key can be renamed. After a rename the sync reads no links and plans a create for every item, which duplicates every issue.
6. **`ready` ignores three lists.** It doesn't look at `remoteMissing`, `leftScope` or `unpromoted` (`plugin.ts:272`).

**C. What is missing**

- A step to restore the epoch, plan and confirm on a redrive.
- A dry-run test that covers cancelled issues.

**D. What is over-built**

- Landing accepted edits through the integration queue. One person editing one line, landed through the normal path, would do.
- `updateMany` aliasing, and the history check after every write (S13), before any updates are even allowed.

**E. Fit**

The reconcile core is pure and sound against rule 4. Runs, exclusive keys and migrations fit the codebase. The seams between them (epoch, write seam, replay) are where it breaks.

**Score: 6.5/10, confidence medium.** I didn't read `plugins/backlog/src/sync.ts` or the runs tests in depth.

**Verdict:** go ahead with W1, creates and pulls only, after changes 1 to 4 below. Hold updates of existing issues (S13) and W2.

**F. The 5 most valuable changes**

1. **Give the run body its own drive epoch.** Add `epoch` to the run scope, have the sync guard use it, and test `runs.fence` called through the kernel inside a sync transaction. Files: `plugins/runs/src/run-scope.ts`, `plugins/runs/src/runs-plugin.ts` (`makeCursor`), `packages/sync/test/store.test.ts`.
2. **Keep cancelled apart from done.** Add `canceled` to the seam's issue state; the projection proposes neither done nor open for it. Files: `plugins/backlog/src/contracts.ts`, `plugins/backlog/src/trackers/linear.ts`, `plugins/workstream/src/projection.ts`.
3. **Journal the pass's read and plan as an activity.** Write sync tables only in `forward` mode, and key `confirm` on the outbox id instead of `sending`. Files: `packages/sync/src/store.ts`, a new `plugins/workstream/src/sync-run.ts`.
4. **Add a write seam.** `backlog.tracker.create` (client UUID) and `.update` (field patch that returns the issue), plus `updatedSince` on fetch. Files: `plugins/backlog/src/contracts.ts`, `plugins/backlog/src/trackers/linear.ts`.
5. **Key the binding on the team id, and make `ready` count all three lists.** Files: `plugins/workstream/src/plugin.ts`, `plugins/workstream/src/contracts.ts`.

**FEEDBACK NEEDED**

1. Points B2 and B3 are inferred from reading the code; neither has been reproduced. Their first failing tests should be a crash between the write activity and `confirm`, and a takeover mid-pass.
```

#### GPT 6.2 Sol

```text
OUGABOUGA.

## SHOWCASE

**6.75/10. High confidence from source inspection. Hold W1 as written.** Typed operations, shared SQLite and pinned run activities fit Harness X. Proceed with manual Linear creates and pulls after fixing claim ownership and create recovery. Defer updates and archives pending the owner’s decision on Linear’s lack of compare-and-set. History can detect an overwrite after it happens. [README.md](<README.md>) · [PRINCIPLES.md](<PRINCIPLES.md>)

1. ✓ **Several objections closed.** Workstream installs the tables. `sync:` controls export independently of `audience`, and scope exit reports `leftScope` without archiving. Body becomes tracker-owned after creation. Labels are ignored. Completeness comes from the adapters, and Linear team/state lookup exists. Backlog’s read still collapses canceled into done. [workstream/plugin.ts](<plugins/workstream/src/plugin.ts:164>) · [workstream/projection.ts](<plugins/workstream/src/projection.ts:16>) · [backlog/trackers/linear.ts](<plugins/backlog/src/trackers/linear.ts:33>) · [backlog/trackers/github.ts](<plugins/backlog/src/trackers/github.ts:128>)

2. ⚠ **Fence partly fixed.** `record` and `confirm` run the guard inside their transaction. The shared `SqlClient` makes that viable, but the rollback probe uses a substitute guard. `runs.lease` reports the current row’s epoch, and `runs.fence` accepts a matching epoch even after lease release. Neither protects an HTTP request already sent. [runtime/profiles.ts](<packages/runtime/src/profiles.ts:526>) · [sync/store.test.ts](<packages/sync/test/store.test.ts:247>) · [runs/journal.ts](<plugins/runs/src/journal.ts:339>)

3. ⚠ **Wake race remains.** A parked run cancels when it sees a newer holder. A start between that check and the transition to `running` can still hit the unique index. Once the newer pass settles, the old one can wake with stale work. Generic `runs.start` can omit the key, and trigger `StartRun` does omit it. Trigger `Invoke` fits the typed wrapper, but admission and recovery need explicit authority. [runs/runs-plugin.ts](<plugins/runs/src/runs-plugin.ts:832>) · [triggers/pipeline.ts](<plugins/triggers/src/pipeline.ts:141>) · [runtime/profiles.ts](<packages/runtime/src/profiles.ts:853>)

4. ⚠ **Replay can duplicate a create.** Generation names exist, but only patch changes bump them, and receipts are keyed by run and activity name. If a rescan cancels a pending intent after a lost create receipt, re-enqueue can mint a second UUID. `confirm` still requires `sending`. A second retry scheduler is overbuilt. Durable create identity is essential. [sync/store.ts](<packages/sync/src/store.ts:186>) · [runs/journal.ts](<plugins/runs/src/journal.ts:32>)

5. ⚠ **Cursor plumbing exists.** Linear buffers the pages and returns no checkpoint. A fully paged delta cannot establish absence. The pilot keys state by tracker/team without repo identity, and `ready` can pass with incomplete reads or duplicate IDs. Normalizer versions are missing. [linear/client.ts](<packages/linear/src/client.ts:162>) · [workstream/plugin.ts](<plugins/workstream/src/plugin.ts:245>) · [sync/store.ts](<packages/sync/src/store.ts:281>)

6. ⚠ **Lander choice fixed on paper.** `integration-queue` is the right backend. Enqueue, persisted entries and staging still require a thread. `integrations.watch` uses process-local notifications, and cancellation cannot recall an in-flight publish. [integration-queue/contracts.ts](<plugins/integration-queue/src/contracts.ts:278>) · [integration-queue/store.ts](<plugins/integration-queue/src/store.ts:17>) · [integration-queue/plugin.ts](<plugins/integration-queue/src/plugin.ts:1008>) · [workspace-jj/workspaces.ts](<plugins/workspace-jj/src/workspaces.ts:1215>)

## Five most valuable changes

1. Enforce binding keys at run admission, make wake and key acquisition atomic, and fence with the drive’s captured claim on the shared transaction. `plugins/runs/src/{journal,runs-plugin,run-scope}.ts`, `packages/sync/src/store.ts`.
2. Reserve a stable create UUID per binding/item. Recover its receipt before replanning and confirm the exact dispatched intent generation. `packages/sync/src/{contracts,store}.ts`, `plugins/workstream/src/plugin.ts`.
3. Expose one manual write operation with an owner-configured repo/team binding and enforce ID, baseline and candidate checks inside it. Carry scoped authority before enabling trigger writes. `plugins/workstream/src/{contracts,plugin,check}.ts`, `plugins/triggers/src/pipeline.ts`.
4. Start with a bounded full pull and explicit workflow-state mapping. Add overlapping delta checkpoints and versioned normalization before incremental operation. `packages/linear/src/client.ts`, `packages/sync/src/{reconcile,store}.ts`, `plugins/workstream/src/projection.ts`.
5. Add pinned non-thread staging to the existing gated queue. Persist the proposal generation and queue entry ID, recheck freshness before publish, and reconcile terminal outcomes from durable state. `plugins/integration-queue/src/{contracts,store,plugin}.ts`, `plugins/workspace-jj/src/workspaces.ts`, `plugins/workstream/src/plugin.ts`.
```

#### DeepSeek 4.1 Flash (`opencode run`, free tier) — failed

```text
Error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.
```

#### Mistral Vibe

```text
## Verdict

**7/10 — confidence: high on the write slice, medium on the landing flow.** Revision 5.3 closes five of the sixth-review objections in code, with failing-first tests I could read; two survive, and one new contradiction is baked into both the design text and the pilot's own output.

## What 5.3 actually closed (verified)

- **Fence inside the write.** `record`/`confirm` take a `guard` and answer it first inside their own transaction (`packages/sync/src/store.ts`, `fenced` + `record`'s `withTransaction`); the test proves a guard's probe row and the intent both roll back (`packages/sync/test/store.test.ts`, "a fence answered inside the write's own transaction"). `runs.fence` is one conditional `UPDATE … WHERE run_id = ? AND epoch = ? RETURNING` (`plugins/runs/src/journal.ts`), raced in `plugins/runs/test/exclusive-start.test.ts`. Real, not prose.
- **Parked pass collision.** Migration `010-exclusive-key-driven` narrows the unique index to `queued|running`, and a woken pass is cancelled "superseded by pass-2" at claim. Real — but that policy now lives in `plugins/runs`, not workstream.
- **No fleet shell tool.** `landq` is gone; the lander is `integration-queue`. Genuine improvement, wrong target (below).
- **`audience` no longer doubles as export.** `sync:` is its own front-matter key with workstream inheritance (`plugins/workstream/src/markdown.ts`, `projection.ts` `exported`). Fixed.
- **Completeness from the seam.** `fetch` answers `{ issues, complete }`, honest about label narrowing (`plugins/backlog/src/trackers/linear.ts`); `remoteComplete` gates `remoteMissing` (`packages/sync/src/reconcile.ts`). Fixed. (GitHub side unread.)
- **Smaller gaps.** Tables installed by the plugin's own migrate (`plugins/workstream/src/plugin.ts`, asserted at zero rows in `test/sync-plan.system.test.ts`); team→id+states and "done is never canceled" (`packages/linear/src/client.ts`); cursor committed in the same transaction (`record`); `write:<localId>:<generation>`; `body: 'create'`, `labels: 'ignored'`.

## What still breaks

- **`#internal` is still exported.** 5.3(6) promises internal items are never projected; `projection.ts` filters only `sync:`, and the snapshot's own test creates `Internal chore #internal` (`test/sync-plan.system.test.ts`). Design text and code disagree; pick one.
- **The cursor has no consumer.** `@notrecode/linear` has `issuesSince`, but the seam takes `{ source }` only, so every pass is a full team read; the test asserts exactly one `query Issues` and no `IssuesSince`. Rule 8's overlapping window is unimplemented; `sync_state.cursor` is written, never read.
- **Per-page recording cancels the pass.** `record` cancels every pending intent not in *this* plan (`local_id NOT IN (planned)`). 5.3(4) wants the cursor committed with each page's effects — that would cancel every other page's intents. Reconcile the whole read, or give `record` the pass's full planned set, before W1.
- **A cancelled run still fences true.** `fence` checks `run_id AND epoch` only, no state, so an operator's `runs.cancel` leaves a pass writing sync rows until its next activity boundary. One predicate fixes it.
- **`integration-queue` is not "the one path to main" and is thread-shaped.** `IntegrationEntry.thread`, `requestedBy`, and `integrations.enqueue { thread }` are required; idempotency, the pin and parking notifications are per thread; the batch stacks thread workspaces. A `{ _tag: 'Revision' }` source is a store + stack + notify change, not a tag. The queue is also off by default, so `workspaces.integrate` stays a second path — S4's justification doesn't hold in this repo.
- **The binding is caller-supplied.** `binding = kind:team` (`plugin.ts`); a mistyped or re-cased team is a fresh binding with no links, so every item is re-created.
- **Read mapping contradicts the write mapping.** `linearClosedStateTypes` includes `canceled` → `closed` → `status: done`, while `stateTypes` refuses canceled on write. A cancelled issue would mark a repo item done.
- **S13 (no CAS) is not buildable as written.** `history` yields `actorId`, but nothing answers "who am I" (no `viewer`), so a foreign edit by the same API key is indistinguishable; `updatedDescription` is a boolean, so body edits are undetectable.

## Over-built

`packages/sync` still ships `claim/recover/resolve/retry`, `sending`/`uncertain`, `attempts`, `next_at` and tests locking them in — the system S5 says W1 deletes. Two coordination mechanisms live at once. Two migrations (`sync-002`, `sync-003`) already patch a schema nothing writes. `updateMany` (aliased batches of 20) has no v1 consumer. The memory remote's cursor is an index, so window semantics are untested.

## Proceed to W1?

Yes, narrowly: creates + pull + propose-only, `dryRun:false` gated on the plan's `ready`, one activity per write, fence inside `record`. That matches `runs` (at-least-once, epoch fence, redrive cap) and `@notrecode/linear`'s read-back. Not yet: updates of existing issues, and any accept path.

## Five most valuable changes

1. Thread a `since`/cursor through the seam so the stored cursor is read: `plugins/backlog/src/contracts.ts`, `plugins/backlog/src/trackers/linear.ts`, `plugins/workstream/src/plugin.ts`.
2. Make `record` cancel only within the pass's whole plan, committing the cursor once: `packages/sync/src/store.ts`, `packages/sync/test/store.test.ts`.
3. Fence on state as well as epoch: `plugins/runs/src/journal.ts` (+ `plugins/runs/test/exclusive-start.test.ts`).
4. Record the binding instead of deriving it per call: `plugins/workstream/src/plugin.ts`, `packages/sync/src/store.ts`.
5. Add `viewer` and a real field-level history read before any update of an existing issue; fix canceled→done: `packages/linear/src/client.ts`, `plugins/backlog/src/trackers/linear.ts`.
```

#### Outcome of blind round 6

| Seat               | B1    | B2      | B3       | B4       | B5       | B6 (rev 5.3)                          |
| ------------------ | ----- | ------- | -------- | -------- | -------- | ------------------------------------- |
| Claude Opus 5.5    | 6     | 6       | 5        | 6        | 6.5      | 6.5 (medium)                          |
| GPT 6.2 Sol        | 5     | 6       | 5.5      | 6        | 5.5      | 6.75 (high)                           |
| DeepSeek 4.1 Flash | 4     | 5       | 4.5      | 6.5      | 6.5      | failed (free-tier limit; not counted) |
| Mistral Vibe       | 5     | 5       | 6        | 7        | 6        | 7 (high)                              |
| **Median**         | **5** | **5.5** | **5.25** | **6.25** | **6.25** | **6.75** (three seats)                |

Below 7: no write slice. All three seats say W1 may start narrowly (manual creates and pulls) once a few fixes land.
Closed: fence inside the transaction, parked-pass collision, export key, completeness from the seam, installed tables,
team/state ids, create-owned body, labels. Still open, checked on the tree:

1. ✓ **The run body cannot read its own drive's epoch** (Opus, Sol): `RunScope` exposes no epoch, and `runs.lease`
   answers the current one, so a superseded drive that re-reads it passes the fence; `runs.fence` checks no state either.
2. ✓ **A cancelled Linear issue reads as done**: `linearClosedStateTypes` holds `canceled`
   (`plugins/backlog/src/trackers/linear.ts:33`) and closed projects to done. (all three)
3. ✓ **`record` cancels every pending intent not in this plan** (`store.ts:264`), which breaks per-page commits; the
   cursor has no consumer through the seam (no `updatedSince` on `backlog.tracker.fetch`). (Vibe, Opus, Sol)
4. ✓ **Replay and create identity**: `confirm` still needs the old `sending` state; a redrive re-plans outside an
   activity; a cancelled-then-replanned create can mint a second UUID. (Opus, Sol)
5. ✓ **The binding is derived from the caller's team key** (`plugin.ts:245`), so a renamed or mistyped key reads no links
   and re-creates every item; it should be recorded, keyed on the team id. (all three)
6. ✓ **No write seam**: `backlog.tracker.push` knows only `Comment | SetState`. (Opus)
7. ⚠ **integration-queue is thread-shaped** (entry, pin, staging, notifications per thread): the S27 source is a real
   reshaping, not a tag. (all three)
8. ✗ Vibe: "`#internal` is still exported against 5.3" — the prompt carried revision 5.2's superseded line; 5.3 makes
   `sync:` the only export rule, as the code does.

### 9.18 Blind round 7 verbatim (revision 5.4, fixture pilot)

Same snapshot. Opus ran through `claude -p` on the default login (a team plan, not the owner's reserved Claude A max account). Flash's free tier was out again, so per the lead the seat ran on the OpenCode Go key `opencode-go-alex` through `flash-seat.sh`, which sends text only: the prompt carried the relevant source inlined (packages/sync, workstream projection and plugin, the Linear tracker, the runs journal head and fence), so this seat did not browse the snapshot. Revision 5.4 and the pilot as pasted:

````text
Revision 5.4 (changes after the sixth outside read; each landed with a failing-first test, in the snapshot):

1. A run body knows its drive's epoch: `RunScope.epoch` (0 in a replay); `runs.fence { runId, epoch }` holds only while that epoch is the claim AND the run is queued or running (one conditional UPDATE). Tests: a body fences on its own epoch while driven; after it settles the same epoch no longer holds; a parked run fences nothing; two racing fences on a driven run, only the current epoch wins.
2. Canceled is never done: `backlog.tracker.fetch` issues carry `resolution: done | canceled | null`; the projection maps a canceled issue to status `canceled`, so it reaches a person as a proposal (`open → canceled`), never as done. Linear's `stateFor` never writes a canceled state for done.
3. `record` cancels only the pending writes of entities the pass considered (`considered`), so one page's commit cannot cancel another's; the stored cursor reaches the tracker: `backlog.tracker.fetch { updatedSince }` (a windowed read is never `complete`, so an issue it did not return is unread, not gone); the dry run starts the window five minutes before the binding's cursor.
4. The binding is keyed on the tracker's immutable id: the fetch answers `scope { id, key }` (Linear's team id) and links are read under `linear:<team id>`; the binding is recorded with a label (the key a person typed), which is how the cursor is found before the id is known.
5. Create identity survives a redrive: a create planned again reuses the earlier unconfirmed create row and its client UUID (Linear's `IssueCreateInput.id`), so a create that reached Linear before its answer was lost is read back, not duplicated; `confirm` settles a pending (sent by a run activity), sending or uncertain write.
6. Write seam: `backlog.tracker.push` takes `Create { title, body, status }` under the caller's UUID (the push `key`) and `Update { title?, body?, status? }` (only the fields given), both answered with the stored issue; Linear resolves the team id and the workflow state; GitHub refuses both with a hint until its adapter slice.

Pilot output (`workstream.sync.plan`, read-only, in the snapshot) on a fixture repository: workstream `Web parity` says `sync: linear`; plan `Files panel` (audience: internal, inherits sync) has 8 items; a second workstream without `sync:` holds one item a link still points at. A recorded Linear team answers 5 issues (one canceled); five links are seeded under the team id as if an earlier sync had run. Result (abridged):
```json
{
 "read": {
  "issues": 5,
  "complete": true
 },
 "ready": false,
 "notExported": 1,
 "creates": [
  [
   "aaaa0001",
   "Highlight",
   "open"
  ],
  [
   "aaaa0004",
   "Ticked by hand",
   "open"
  ],
  [
   "aaaa0006",
   "Run",
   "done"
  ],
  [
   "aaaa0007",
   "Preview",
   "done"
  ]
 ],
 "updates": [
  {
   "localId": "aaaa0002",
   "remoteId": "uuid-2",
   "patch": {
    "title": "Edit lines"
   },
   "expectedBase": {
    "title": "Edit"
   }
  }
 ],
 "proposals": [
  [
   "aaaa0003",
   "title",
   "Search",
   "Search files"
  ],
  [
   "aaaa0008",
   "status",
   "open",
   "canceled"
  ]
 ],
 "remoteMissing": [
  {
   "localId": "aaaa0005",
   "remoteId": "uuid-5"
  }
 ],
 "leftScope": [
  {
   "localId": "dddd0001",
   "remoteId": "uuid-d"
  }
 ],
 "archives": [],
 "candidates": [
  {
   "localId": "aaaa0001",
   "remoteId": "uuid-9",
   "identifier": "ENG-9",
   "title": "Highlight"
  }
 ],
 "baseline": [
  [
   "aaaa0004",
   "Ticked by hand"
  ]
 ]
}
```
Nothing was written.
````

#### Claude Opus 5.5

````text
OUGABOUGA. Verdict: **7/10, medium confidence.** 5.4 closes most of review six on paper. Me say go to the creates-and-pulls slice, but only after the three gates in section D. Nothing here run; me read code only.

## SHOWCASE

**A. Did 5.4 close review six's objections?**
1. ✓ The run body now knows its epoch: `RunScope.epoch` (`plugins/runs/src/run-scope.ts:31`). The fence holds only while the run is queued or running (`journal.ts:343`), and `exclusive-start.test.ts:128,149` cover that.
2. ✓ Canceled is no longer read as done: `resolution` comes from Linear's state type (`backlog/src/trackers/linear.ts:42`). `stateFor` never picks a canceled state (`packages/linear/src/client.ts:61,224`).
3. ✓ `record` cancels pending writes only for entities in `considered` (`packages/sync/src/store.ts:288`). The stored cursor now reaches the tracker as `updatedSince`, and a windowed read is never `complete` (`linear.ts:103`).
4. ⚠ Half closed: the binding key. Links are keyed on the team id, but every write still finds the team by its key (`linear.ts:113` calls `linear.team({ key })`). If a team is renamed and another team takes the old key, the next create lands in the wrong team.
5. ✓ A redrive keeps the create's identity. The unconfirmed create row and its UUID are reused (`store.ts:217-225`). On a lost answer, the client reads the issue back by that id (`client.ts:246-252`). `confirm` accepts a `pending` row (`store.ts:340`).
6. ✓ A write seam exists: `backlog.tracker.push` takes `Create` and `Update` (`backlog/src/contracts.ts:655-675`). It stays off MCP (`mcp/src/harness-exposures.ts:2317`).

**B. Fit with the rest of the codebase**
1. ✓ Storage fits. The sync tables use the plugin's own prefix and the shared `migrate` ledger (`packages/storage/src/index.ts:28`). Runs and the sync tables share one `notrecode.sqlite`, so the fence can join the same transaction in principle.
2. ⚠ **The biggest W1 risk.** Nothing proves the real `runs.fence`, called through the kernel inside `store.record`'s `withTransaction`, uses the same connection. The store test only uses a local probe guard (`sync/test/store.test.ts:261`). If the kernel runs the runs plugin under its own captured context, the fence may run outside the transaction, or deadlock on SQLite's single connection.
3. ✓ Triggers are out of this slice, which is correct: S10 says they skip an `ApprovalRequired`.
4. ✓ The landing flow is untouched by a creates-only slice. The `integration-queue` `Revision` source is still plan-only, so the accept path has nowhere to land yet. That is fine as long as accept stays deferred.

**C. What would still break**
1. ⚠ **Duplicate creates after the first pass.** Once a cursor exists, the tracker read is windowed. An older Linear issue with the same title is never returned, so it never becomes a candidate, and a new local item gets created as a duplicate. `ready: false` only catches candidates it actually saw.
2. ⚠ **Orphaned remote issues.** A create can be sent and lose its answer, and the item then leaves the plan (for example, it gets `#internal`). The row is then cancelled or stays pending, `confirm` ignores a cancelled row (`store.ts:340`), and no link is written. The Linear issue then belongs to nothing, and no list reports it.
3. ⚠ **A canceled proposal can't be accepted.** The markdown only knows `#done` and `#open` (`markdown.ts:21,57`). An `open → canceled` proposal stays open and blocks the status field (`store.ts:182`).
4. ⚠ **A create whose read-back is stale.** If someone edits the issue in Linear before the read-back, the read-back becomes the base. The difference then turns into an update intent, which this slice never sends.

**D. Gates before the creates-and-pulls slice**
1. A failing-first test that runs `store.record` with `guard = kernel.invoke(runsFence, …)` from inside a real run body, then asserts a superseded drive leaves no rows and causes no deadlock.
2. Writes go to the bound team id, never to a typed key.
3. When a pass plans any create, it re-reads the full tracker (or checks titles unwindowed) and refuses while a candidate is waiting.

**E. Over-built**
1. `claim`, `retry`, `recover` and `resolve`, plus the `sending` and `uncertain` states, are now dead under S5 (`store.ts:317-370`). Delete them in W1 rather than carrying two write models.
2. `updateMany`, `history` and proposal decisions sit ahead of any caller. Keep them, but freeze their surface.

```diff
- const team = yield* linear.team({ key: yield* teamOf(source) })
+ const team = yield* linear.teamById({ id: source.scopeId })   // the bound id, not the typed key
```

**F. The 5 most valuable changes**
1. Real fence-in-transaction integration test: `packages/sync/test/store.test.ts`, `plugins/workstream/test/` (new), `plugins/runs/src/runs-plugin.ts:1433` if the context leaks.
2. Write to the team by id: `plugins/backlog/src/trackers/linear.ts:110-135`, `packages/linear/src/client.ts:207`, `TrackerSource` in `plugins/backlog/src/contracts.ts`.
3. Duplicate guard for creates: unwindowed candidate check in `plugins/workstream/src/plugin.ts:235-290`, plus the `candidates` rule in `packages/sync/src/reconcile.ts`.
4. Surface orphaned creates: a sent-but-unlinked list instead of a silent cancel, in `packages/sync/src/store.ts:288-291,340`, `packages/sync/src/contracts.ts`.
5. Remove the outbox write path and give canceled a representation (`#canceled`, or mark it remote-owned with no proposal): `packages/sync/src/store.ts:317-370`, `plugins/workstream/src/markdown.ts`, `projection.ts`.

**Answer:** yes, proceed to the first write slice, with D1–D3 as its failing-first tests. Leaving updates of existing issues and the accept path for later is right.

Nothing else — all good.
````

#### GPT 6.2 Sol

```text
OUGABOUGA

## SHOWCASE

**7.25/10 fit. High confidence from source inspection.** Proceed with a Node-only `sync.run` for human-invoked Linear creates and pulls. Gate live writes on the first four changes below. Defer existing-issue updates, archives, triggers and acceptance. Verified by reading and grepping the snapshot. End-to-end crash recovery and live Linear behavior remain unverified.

1. **5.4 closes the six objections in the individual components.** The body gets its epoch and parked or settled runs fail the fence. Linear cancellation survives projection. `considered` limits outbox cancellation, and the five-minute overlap reaches Linear as `updatedSince`. Links use the team UUID. Replanned creates retain their client UUID, `confirm` accepts `pending`, and `backlog.tracker.push` implements create and field patches. Workstream still registers only the dry run for sync. [Runs journal](<plugins/runs/src/journal.ts:335>), [packages/sync/src/store.ts](<packages/sync/src/store.ts:194>), [plugins/workstream/src/plugin.ts](<plugins/workstream/src/plugin.ts:270>), [Linear adapter](<plugins/backlog/src/trackers/linear.ts:35>)

2. **The storage fit is good. The writer guarantee is incomplete.** Prefixed migrations and a same-client transactional fence fit the shared `SqlClient`. The fence is optional in the store, ignores lease expiry, and covers SQLite only. `runs.fork` drops `exclusiveKey`. A parked pass can resume after its successor settles. Triggers can invoke operations or start runs, and `ownerOnly` admits owner-rooted automation. [packages/storage/src/index.ts](<packages/storage/src/index.ts:24>), [plugins/runs/src/runs-plugin.ts](<plugins/runs/src/runs-plugin.ts:839>), [plugins/triggers/src/pipeline.ts](<plugins/triggers/src/pipeline.ts:141>)

3. **Binding and recovery can still break.** Two repositories sharing an installation also share `linear:<team UUID>` state. Cursor lookup by label can pick up a reassigned key’s old watermark. The exposed preview accepts both an endpoint and a server-resolved secret reference. After a lost create response, preview can flag its own issue as a duplicate candidate because it reads links and ignores pending create UUIDs. `confirm` checks intent ID and state alone. Windowed reads also miss older title matches, and the fetch seam buffers pages without returning a resumable cursor. [Runtime config](<packages/runtime/src/config.ts:594>), [Workstream preview](<plugins/workstream/src/plugin.ts:217>), [Workstream input](<plugins/workstream/src/contracts.ts:149>), [Linear client](<packages/linear/src/client.ts:130>)

4. **Landing fits W2.** `integration-queue` already gates pinned sources, but enqueue and checks require a thread workspace. Its watch uses process-local PubSub, and cancellation of running work waits for a boundary. Acceptance needs durable proposal-generation tracking and a policy for `canceled`, which has no work-file status. W1 already has two retry lifecycles in the design. Keep the runs journal and retire the legacy send lifecycle. [Queue contract](<plugins/integration-queue/src/contracts.ts:278>), [Queue watch](<plugins/integration-queue/src/plugin.ts:940>), [Work-file parser](<plugins/workstream/src/markdown.ts:129>)

## Five most valuable changes

1. **Bind repository identity to the resolved team UUID.** Resolve approved credentials and endpoint from that binding. Key links, watermark and exclusivity together. `plugins/workstream/src/{contracts,plugin}.ts`, `plugins/backlog/src/trackers/linear.ts`.
2. **Enforce direct human admission.** Bind authorization to the exact run ID, block generic starts and forks, and permit recovery of that authorized run. `plugins/workstream/src/plugin.ts`, `plugins/runs/src/runs-plugin.ts`.
3. **Make creates crash-safe.** Freeze commit, intent generation and UUID. Reconcile UUIDs before candidate checks. Journal the remote receipt, then confirm the matching generation under a mandatory in-transaction fence. `packages/sync/src/store.ts`, `plugins/runs/src/journal.ts`, `plugins/workstream/src/plugin.ts`.
4. **Make pulls resumable and create checks complete.** Commit page effects with their cursor. Check older matches and duplicate local IDs before creating. `packages/linear/src/client.ts`, `plugins/backlog/src/contracts.ts`, `plugins/workstream/src/{plugin,check}.ts`.
5. **Add pinned revision sources for W2.** Persist queue ID and proposal generation, revalidate before landing, and reconcile from the ledger. `plugins/integration-queue/src/{contracts,store,plugin}.ts`, `plugins/workspace-jj/src/contracts.ts`.
```

#### DeepSeek 4.1 Flash (opencode-go-alex, text with inlined code)

```text
**Score: 7/10, confidence 0.75.** Revision 5.4 is materially closer, but I would not start W1 unchanged.

It mostly closes the sixth review. Canceled Linear issues no longer read as done (`plugins/workstream/src/projection.ts` maps `resolution: canceled` to `canceled`; `plugins/backlog/src/trackers/linear.ts` preserves it). `record` cancels only `considered` entities (`packages/sync/src/store.ts`). The cursor reaches `backlog.tracker.fetch { updatedSince }` (`plugins/workstream/src/plugin.ts`). Binding uses `scope.id`, with the typed key only as label. Create identity is reused for a replanned create, and `backlog.tracker.push` exists as a write seam. The `runs.fence` SQL is the right primitive (`plugins/runs/src/journal.ts:339`).

But the fence/transaction story is still unsafe. `record` and `confirm` accept an opaque `Guard: Effect<boolean, …>` and run it inside `withTransaction` (`packages/sync/src/store.ts`). Nothing ensures that guard uses the same `SqlClient`/connection as the sync writes. If W1 passes `runs.fence` as a kernel operation, the fence and sync-table writes are separate transactions; a stale writer can fence true, lose the claim, then commit sync rows. That directly undermines S5/S6 and the “fenced inside each sync-table transaction” premise. Fix by executing the fence SQL through the store’s own `SqlClient` in the same transaction, or pass `{runId, epoch}` into `record`/`confirm`.

Second W1 blocker: `confirm` takes only intent `id`, not generation or epoch. A delayed activity can confirm a newer pending intent row or advance base with an old result. The activity name includes generation, but `confirm` does not enforce it. W1 needs generation/epoch in the confirmation contract.

Canceled status is only half-modeled. `projection.ts` can read `canceled`, but local status is still `done | open`; `statesAt`/markdown has no `#canceled`. Accepting an `open → canceled` proposal has no valid work-file edit. Since W1 leaves accept for later, this is not a W1 blocker, but it is a design gap; either add explicit local canceled representation or make canceled proposals reject-only.

The dry-run slice is misstated. P1 says no `workstream_sync_*` table is created, but `plugins/workstream/src/plugin.ts` installs `SyncStore.migrations` in plugin setup, before `workstream.sync.plan` runs. A dry run through the plugin will create the tables. Either move sync migrations out of setup or change the P1 promise/test.

Cursor behavior is conservative but means `complete` is false after the first windowed read, so `remoteMissing` will practically never be detected in normal synced operation. That needs an explicit periodic full scan or accepted limitation.

Proposal supersession is incomplete. `reconcile.ts` refreshes/supersedes only when the remote moves. If the local value changes while a proposal is open, `from` and generation are not updated; a person can accept a proposal against a local value they no longer have.

Over-built: `packages/sync/src/store.ts` still carries the old outbox writer (`claim`, `recover`, `resolve`, `sending`, `uncertain`) while S5 moves sends to run activities. Shipping W1 with both paths is confusing and risks two writers.

Verdict: do not start W1 as-is. Fix fence atomicity and confirmation generation/epoch first. The first slice is otherwise sound: manual creates/pulls, no updates, no accept, explicit `sync.run`, and activities are a good boundary.

**5 most valuable changes**
1. Make the fence transactional inside the store, not an opaque effect: `packages/sync/src/store.ts`, `plugins/runs/src/journal.ts`, `plugins/workstream/src/plugin.ts`.
2. Add generation/epoch to `confirm` and reject stale confirmations: `packages/sync/src/store.ts`, `packages/sync/src/contracts.ts`.
3. Add explicit local canceled status or make canceled proposals reject-only: `plugins/workstream/src/projection.ts`, `markdown.ts`, `recap.ts`.
4. Make the dry run truly non-migrating or change the P1 promise: `plugins/workstream/src/plugin.ts`, `packages/sync/src/store.ts`.
5. Remove the legacy outbox write path before W1: `packages/sync/src/store.ts`, `packages/sync/src/contracts.ts`.
```

#### Mistral Vibe

```text
## Verdict

**7.5/10** — sound, and the first real fit with this tree. Confidence: high on code facts, medium on the unbuilt slice (no shell available, so "no caller" means "no caller in the two consumers I read end to end").

**Checks out.** `packages/sync/src/reconcile.ts` is pure and does what the rules say: per-field ownership including `create`, `remoteComplete`/`localComplete` gating `remoteMissing`/`archives`, `leftScope` never archives. `store.ts` is `SqlClient`-only with prefixed tables, and the four 5.4 items are in it: `considered` limits cancellation, `cursor` commits inside the same transaction (`COALESCE` preserves it), the guard runs before any row, `decide` refuses a stale generation, `enqueue` reuses a cancelled create's `idempotency_key`, `confirm` takes pending/sending/uncertain. Proof is unusually good: 13 cases in `packages/sync/test/store.test.ts`, and `plugins/workstream/test/sync-plan.system.test.ts` runs real jj against a recorded Linear endpoint, asserts only `query Team`/`query Issues` were sent and all four `workstream_sync_*` tables are empty.

**Sixth review: all seven objections closed** — epoch (`plugins/runs/src/run-scope.ts:31`, replay pins 0), fence gated on `state IN ('queued','running')` (`journal.ts` `fence`), canceled ≠ done (`projection.ts` `resolution`, `stateFor` excludes canceled), `considered`, cursor → `updatedSince`, `linear:<team id>` binding with a label column, create-UUID reuse, and `backlog.tracker.push` as the seam.

## What still breaks

1. **The fence is not proven as the guard.** `store.test.ts` uses a probe-row guard, not `runs.fence`. And `runs.fence` only stamps `updated_at`: two writers presenting the same epoch both get `held:true`. The mutex is `exclusiveKey`; the fence is a liveness check. Say so.
2. **Parking kills the fence.** `journal.ts` fence requires queued/running, so a sync run that awaits an approval or `runs.retry` cannot write at all — exactly where the lost-answer create needs to reconcile. Worse, `claim` bumps the epoch on resume, so a guard closure built once per pass goes stale. 5.3.2's "cancelled: superseded by pass-2" has no test in the snapshot and no implementation, and a resumed pass whose key a newer pass holds will hit `runs_exclusive_driven` as a constraint error, not a clean cancellation.
3. **Transaction across the network.** "Fenced inside each sync-table transaction" either holds SQLite's write lock across an HTTP round trip (blocking the runs journal and threads) or doesn't cover the write. Split it: `activity('write:<id>:<gen>')` does read → push → confirm; the transaction covers intent + confirm only.
4. **`#internal` is projected.** `projection.ts` `exported()` reads only `sync`, and `sync-plan.system.test.ts` asserts an `#internal` line is created. 5.2.6 is false; internal-audience plans get published.
5. **Accept path has no seam.** `integration-queue/src/contracts.ts` takes `{ thread }`; there is no `Revision` source and no `landing.submit`. W2 is more than a new op.

Also: `backlog/src/sync.ts` ignores `resolution`/`complete`/`scope` (its own loop still shows canceled as closed — the fix lives only in the new path); `plugin.ts` `windowStart` queries `workstream_sync_state` by raw SQL and by label, so two bindings sharing a label share a cursor; `promote` records no actor; normalizers are unversioned (rule 4).

## Over-built

The outbox state machine still in the tree against S5's own decision: `claim`/`retry`/`recover`/`resolve`, `attempts`/`next_at`/`last_error`/`resolvedBy`, `sending`/`uncertain`. That is a second durability system beside `plugins/runs` — a live "one concern, one system" violation, not a planned one. `archives`/`remoteMissing`/`leftScope`/`unpromoted`/`withdrawals` have no actor anywhere.

## Proceed?

Yes — creates and pulls only, human-invoked, no trigger. It is the safest slice this design has had: pull is already proven, and the client-UUID read-back makes creates genuinely redeive-safe. Conditions: delete `claim`/`retry`/`recover`/`resolve` in this revision, not later; no approval inside the pass; and land one test where `runs.fence` itself is the guard.

## Five changes

1. `plugins/workstream/src/plugin.ts`, `packages/sync/src/store.ts` — the `workstream.sync` run kind, `runs.fence` as `record`'s guard, proven by a superseded-run test.
2. `packages/sync/src/store.ts`, `contracts.ts` — remove the outbox state machine now.
3. `plugins/runs/src/journal.ts`, `run-scope.ts` — let a parked body fence (or document that a sync pass must never park), with a test.
4. `plugins/workstream/src/projection.ts` — honour `audience`/`#internal`, or withdraw 5.2.6.
5. `plugins/inbox/src/contracts.ts`, `plugins/workstream/src/contracts.ts` — a notification kind with accept/reject actions, so proposals are reachable.
```

#### Outcome of blind round 7

| Seat               | B1    | B2      | B3       | B4       | B5       | B6       | B7 (rev 5.4)             |
| ------------------ | ----- | ------- | -------- | -------- | -------- | -------- | ------------------------ |
| Claude Opus 5.5    | 6     | 6       | 5        | 6        | 6.5      | 6.5      | 7 (medium)               |
| GPT 6.2 Sol        | 5     | 6       | 5.5      | 6        | 5.5      | 6.75     | 7.25 (high)              |
| DeepSeek 4.1 Flash | 4     | 5       | 4.5      | 6.5      | 6.5      | failed   | 7 (0.75; text-only seat) |
| Mistral Vibe       | 5     | 5       | 6        | 7        | 6        | 7        | 7.5 (high)               |
| **Median**         | **5** | **5.5** | **5.25** | **6.25** | **6.25** | **6.75** | **7.125**                |

At the bar. All four say: proceed to W1, manual creates and pulls only, never on a trigger. Their W1 gates, each
built into W1 with a test: the real `runs.fence` through the kernel inside the store transaction (no deadlock, a stale
epoch records nothing); `confirm` checks the generation sent; the legacy send lifecycle removed; writes refuse a team
key that now names another team; creates only from a complete read with no candidate waiting.

Checked and left for later: a canceled proposal has no work-file representation yet (accept is not in W1); a windowed
read cannot find an older same-titled issue (W1 always reads the whole team); the proposal's `from` is not refreshed
when the local value moves; normalizers are unversioned; integration-queue's `Revision` source is still plan-only.
✗ Vibe: "`#internal` is projected against 5.2.6" — the prompt still carried 5.2's superseded line; 5.3 made `sync:` the
only export rule. ✗ Vibe: "the superseded cancellation has no test" — `plugins/runs/test/exclusive-start.test.ts` has it.

## W1 on real Linear, 2026-12-07

W1 (`workstream.sync.run`, tip `18d3eb3db829`) run against Linear's real GraphQL API, not a fixture. Team created for
this proof only: `notrecode-test` (key `MTEST`), id `325b28a7-72e7-4ddd-8fed-a159f03cb983`, in the owner's `astahmer`
organization; nothing else was created there. Its workflow states: Backlog `e5516242…`, Todo `16e231f7…`, In Progress
`e03f95d5…`, Done `bd1d7446…`, Canceled `7059dd2c…`, Duplicate `9f00c784…`. The key reached the process as
`NOTRECODE_SECRET_LINEAR_API_KEY` (the `secret:` reference the tracker names) and was never printed or written down.

Scratch home (never `~/.notrecode`) and a scratch jj repository holding one workstream file (`id: ws000001`,
`sync: linear`) and one plan file (`id: pn000001`) with three checklist items `^aaaa0001` to `^aaaa0003`.

| Pass | Invocation                                                                    | Result                                                                                                                                                                                                                                                                |
| ---- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `workstream.sync.run` without `apply`                                         | `applied: false`; read 0 issues, `complete: true`; plan 3 creates, 0 updates, 0 proposals; no `IssueCreate` sent                                                                                                                                                      |
| 2    | `workstream.sync.run --apply`                                                 | `state: completed`; created 3: `aaaa0001`→`MTEST-1` `e629c54c-32f8-4a75-afc5-f9d90052a755`, `aaaa0002`→`MTEST-2` `56167557-39c5-419d-a7ec-c482082e7f42`, `aaaa0003`→`MTEST-3` `dd115fa0-2f01-458a-bad4-b15e11b15bae`; binding `linear:325b28a7…`; pulled 0, blocked 0 |
| 3    | `--apply` again                                                               | created 0, pulled 0, proposals 0; the team still holds exactly 3 issues (idempotent, no duplicate)                                                                                                                                                                    |
| 4    | `--apply` after adding `^aaaa0004` to the plan                                | created exactly 1: `aaaa0004`→`MTEST-4` `8638713d-86c0-4dda-bbb9-b109aec39032`; the team then held exactly 4 issues, the ids the sync recorded                                                                                                                        |
| 5    | `MTEST-3` closed in Linear (`stateId` set to Done by the API), then a preview | read 4 issues, `complete: false` (windowed read); plan 0 creates, 0 updates, **1 proposal**: `aaaa0003` status `open`→`done`, `remoteVersion` `2026-12-07T22:23:44.384Z`                                                                                              |

The client ids are Linear's own: `issue(id: <uuid>)` answers each stored issue, so a create is Linear's `IssueCreateInput.id`
and a retry reads back by that id instead of sending again. After pass 5: `workstream_sync_link` 4 rows, `workstream_sync_outbox`
4 `done`, `workstream_sync_proposal` 1 `open`, `workstream_sync_state` cursor `2026-12-07T22:23:44.384Z`; four
`workstream.sync` runs, all `completed`.

Verified: `notre workstream sync run … --apply` ×3 on a scratch home → 4 creates, 0 duplicates, 1 proposal after a Linear
close. Unverified: updates and archives (not in W1), a pull `apply` settling the proposal, the same run on a trigger
(refused by design).
