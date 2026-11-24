# @maocode/drafts

Shared drafts: several people and agents edit one prompt, plan or note at the same time, without a conflict. The content
is a CRDT, so two editors that never saw each other's writes merge instead of one overwriting the other; the plugin
stores and replays CRDT bytes, it never merges text itself.

Gap row VT18 ([plans/14](../../plans/14-gap-audit.md#18-recommendations-from-the-vision-intent-check-2026-11-24),
`CANDIDATE` with the user leaning `MUST`, [plans/09](../../plans/09-decisions.md)); VISION 6.12. Off by default: turning
the built-in on is the opt-in.

## What it provides

| Entry                       | Exports                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@maocode/drafts`           | `draftsPlugin`, `makeDraftsPlugin`, `makeFollower`, `makeStore`, `draftsTopic`, every contract, the bounds and their defaults                                 |
| `@maocode/drafts/contracts` | Operation definitions, Schemas (`DraftSummary`, `DraftDocument`, `DraftEvent`), errors, `operations`: schema-only, so a page or another plugin imports no Yjs |
| `@maocode/drafts/settings`  | `DraftsOptions`: the config Schema the runtime's settings registry reads                                                                                      |

| Operation         | Kind         | What                                                                                                                                                                                |
| ----------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `drafts.create`   | mutation     | Creates a draft from an optional text, optionally linked to a thread and a message (references, not copies). The title defaults to the first line. Returns the whole state, base64. |
| `drafts.get`      | query        | One draft's metadata, its whole text and its CRDT state. `Y.applyUpdate(doc, state)` opens it for editing.                                                                          |
| `drafts.list`     | query        | Most recently edited first; `search` matches the title or the id, `thread` keeps one thread's drafts, `limit` caps the rows.                                                        |
| `drafts.update`   | mutation     | Applies one edit: a CRDT update as base64 (one `doc.on("update")` delta). Concurrent editors never conflict. Returns the new log position.                                          |
| `drafts.watch`    | subscription | A snapshot (whole state, base64) then one `Updated` per edit in log order; reconnect with the last `seq` (`after`). Ends with `Removed`.                                            |
| `drafts.snapshot` | mutation     | Folds the update log into a snapshot now and returns the compacted state. The plugin also does this on its own, so this is for a caller that wants it earlier.                      |
| `drafts.remove`   | mutation     | Deletes the draft and its log; `confirm: true` is required.                                                                                                                         |

A draft is one Yjs document with two parts: its body (a text) and its title (a map), so a rename is an ordinary edit
that travels the same way as the body and merges the same way. The thread and message links are plain reference columns:
stored by id, never a copy, and the draft does not change when the message does.

## CRDT choice: Yjs (adopted)

| Candidate       | Verdict  | Why                                                                                                                                                                                          |
| --------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Yjs 13.6.33** | adopted  | Pure TypeScript (no WASM, no async init), one binary update format whose merge is the whole product, small API (`encodeStateAsUpdate` / `applyUpdate`), deterministic ordering by client id. |
| Automerge       | rejected | Its core is WASM: roughly doubles the install size and the load path, and its API is asynchronous, for a feature that needs neither.                                                         |
| Built here      | rejected | A correct text CRDT (interleaving, tombstones, causal readiness) is a multi-month library, not a plugin detail.                                                                              |

The exact version is pinned in `package.json`; the types were read from `node_modules/yjs/dist/src/*.d.ts`, not from a
README. Recorded in [plans/09](../../plans/09-decisions.md).

## Storage and the bounded log

SQLite, through `@maocode/storage-sqlite` (`migrate({ plugin: 'drafts' })`), WAL and a 5 s busy timeout so several
processes on one home share it. Base64 is stored as TEXT, not BLOB, because the `node`, `bun` and Durable Object drivers
disagree on binary values and a draft is small next to a portable contract.

| Table             | What                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------- |
| `draft_documents` | Metadata, the log head (`seq`) and the compaction watermark (`compacted_through`)     |
| `draft_snapshots` | One row per draft: the compacted CRDT state at `seq`                                  |
| `draft_updates`   | The re-read window: one CRDT update per log position, the rows a watcher resumes from |

1. **The log is a resume window, not a history.** Every edit appends one row and bumps `seq` (the watch cursor). Once the
   unseen span passes `maxLogUpdates` (default 64), the merged state replaces the snapshot at that position and the folded
   rows are deleted, in the same transaction. The log therefore stays bounded however long a draft is edited.
2. **One writer at a time, across processes.** `drafts.update` allocates its position with a single
   `UPDATE draft_documents SET seq = seq + 1 … RETURNING`, as the first statement of the transaction, so two processes can
   never assign the same `seq`; SQLite's write lock orders them. Inside one process a semaphore serializes writes.
3. **A re-read, not a lost edit.** A watcher holds its own cursor; it reads the log rows after it from the store rather
   than from bus payloads, so a dropped notice costs a re-read. A cursor that fell into the folded range gets a fresh
   `Snapshot` instead of silence (tested by driving the follower directly).
4. **Bounded memory.** Materialized documents are cached per process (LRU, `maxCachedDocuments`, default 32) and only
   trusted when their position _and_ compaction watermark match the row, so another process's write is never papered
   over. A reload or a second process rebuilds from snapshot + log.
5. **Base64 in the contract, bytes in the CRDT.** Decoding happens once at the boundary (`document.ts`); a payload that is
   not base64 is a `DraftInputInvalid`, never a crash.

## Every channel

The six unary operations are marked with `exposeTools` (`plugin.ts`), so from that one declaration they are agent tools,
MCP tools, generated `mao drafts …` commands (flags from their Schema, the draft id as the first argument, completed from
`drafts.list`) and web
palette actions. `drafts.watch` is a subscription, so like every other watch in the harness it is an `Internal` exposure
(`tools are unary calls`) and gets the hand-written `mao drafts watch` command plus the client exposure
(`packages/runtime/src/exposure.ts`), so a remote view follows it too.

`drafts.snapshot` and `drafts.remove` stay out of the default client exposure: compaction is a storage detail and removal
is destructive, both for the caller that asked.

## Configuration

`plugins.builtin.drafts` (`config.json`). The built-in is **off by default**; `enabled: true` (or `mao plugins enable
drafts`) turns it on, and nothing else is required.

| Field                | Default | Meaning                                                                              |
| -------------------- | ------- | ------------------------------------------------------------------------------------ |
| `maxCharacters`      | 200 000 | Characters one draft holds; a write past it is refused with `DraftTooLarge`.         |
| `maxLogUpdates`      | 64      | CRDT updates the log keeps before folding into a snapshot.                           |
| `maxDrafts`          | 500     | Drafts one installation keeps; creating past it is refused with `DraftLimitReached`. |
| `maxUpdateBytes`     | 8 MiB   | Decoded bytes one `drafts.update` may carry.                                         |
| `maxCachedDocuments` | 32      | Materialized documents kept in memory for the co-edited drafts.                      |

## Use

```ts
import { CurrentInvocation, makeKernel, withInvocation } from '@maocode/kernel'
import { draftTextName, draftsCreate, draftsGet, draftsUpdate, draftsWatch } from '@maocode/drafts'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Y from 'yjs'

const invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'local' }

const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([draftsPlugin])
  const call = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(withInvocation(invocation))

  const created = yield* call(kernel.invoke(draftsCreate, { text: '# Plan\n', thread: 'thread-1', message: 'message-9' }))

  // The state is a real Yjs document: edit it with Yjs and send each delta back.
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Base64.decode(created.state).success)
  doc.on('update', update => {
    void Effect.runPromise(call(kernel.invoke(draftsUpdate, { draftId: created.draft.id, update: Base64.encode(update) })))
  })
  doc.getText(draftTextName).insert(doc.getText(draftTextName).length, '- step\n')

  // Another editor follows the same draft live.
  const events = kernel.stream(draftsWatch, { draftId: created.draft.id }).pipe(Stream.provideService(CurrentInvocation, invocation))
}).pipe(Effect.provide(node({ filename: 'mao.db' })), Effect.scoped)
```

`drafts.watch` declares `resume: { cursor, from }` and `onGenerationChange: 'restart'`: a dropped socket or a plugin
reload resumes from the last `seq` and re-sends the snapshot, so the client's view is replaced, never replayed.

## Tests

`pnpm exec vitest run plugins/drafts` (in-process, a temp SQLite file per test, real Yjs clients — no mocks, no sleeps):

1. a draft is created with a derived title, its references and its state, which opens as a real Yjs document;
2. listing is newest-first, filters by thread and searches title/id; an empty draft gets `Shared draft`;
3. removal needs `confirm: true` (the contract refuses anything else) and the draft is then not found;
4. an edit applies and a draft past `maxCharacters` is refused, changing nothing and taking no log position;
5. a rename travels as a CRDT update and the mirrored title column follows it;
6. **two clients editing at the same time converge to the same text**, both edits present, and the stored draft is that
   text (not one editor winning);
7. **an offline client merges on reconnect**: it pushes a stale-based delta, both edits survive and both editors agree;
8. `watch` sends a snapshot then the deltas (the delta applies to a peer), and a reconnect at a cursor gets a snapshot
   holding what was missed;
9. **two processes on one database see each other's edits through the events-bus** (two connections, two buses, one file);
10. a payload that is not base64 is refused, changing nothing;
11. **the update log stays bounded after compaction**: 50 edits with `maxLogUpdates: 8` keep ≤ 8 rows, the text is intact,
    snapshot + retained rows rebuild it, and a fresh process reads it from the store alone;
12. `drafts.snapshot` folds now and returns a state usable as a fresh base;
13. a watcher whose cursor fell into the folded range gets a fresh snapshot (driven on `makeFollower`, deterministic);
14. two editors sharing one bounded log converge, with every edit present;
15. removing a draft ends its watcher with `Removed`.

The CLI channel has recorded evidence next to it: [drafts-session.txt](../../apps/cli/artifacts/drafts-session.txt) is one
session that enables the built-in, creates a draft linked to a thread message, applies an editor's CRDT delta through
`mao drafts update`, then shows a second process's `mao drafts watch` printing that snapshot and the delta line, then
compacts and removes it. That is the two-OS-processes case the tests cover with two connections in one process.

**Proven to fail without the fix** (recorded 2026-11-25, this machine): with the compaction trigger in
`store.ts#applyUpdate` disabled, tests 11, 13 and 14 fail — `the log keeps at most 8 rows after compaction, saw 50`,
`the automatic compaction folded rows the cursor still needs`, `the log stayed bounded with two writers`. Restored, all
pass.

## Not built

1. **A web editor view.** Built 2026-11-25 in `apps/web` (the `draft` panel kind and "Share as draft" on a message;
   apps/web README design decision 21, `apps/web/test/drafts.system.test.ts`, plans/17 DR1). The kind is registered by
   the shell while this plugin is on, not declared here with `contributeUi` (a Builtin source would move the
   declaration into this plugin).
2. **Per-draft permissions.** Any caller that may invoke `drafts.*` may read any draft, like the backlog board; the
   members plugin guards threads and messages, not drafts. Sharing a draft is sharing its id.
3. **A socket transport for remote installations.** Watchers share one home through the events-bus `sqlite` backend; the
   bus's transport for a remote installation is the events-bus plugin's open item, so a draft does not yet follow a
   remote peer.
4. **Body search.** `drafts.list` searches the title and the id only, so a keystroke never rewrites the whole body into a
   search column.
5. **Undo, comments, presence and cursors.** A CRDT makes them possible (`Y.UndoManager`, awareness); none is built.

## Provenance

Yjs 13.6.33 (MIT, `yjs/yjs`). Nothing ported from another project: the storage, the bounded log, the resume contract and
the events-bus notices are written against maocode's own contracts (`@maocode/kernel`, `@maocode/storage-sqlite`,
`@maocode/events-bus`, `@maocode/mcp`).
