# @maocode/memory

Durable notes, ranked search and prompt-ready digests over SQLite, behind five operations in the kernel. It is the
storage-and-retrieval half of the `@dshfiles/memory` prototype: the agent loop saves what a future thread could not
cheaply rediscover, searches it when a task touches earlier work, and appends a bounded digest to a prompt.

## What it provides

| Operation       | Kind     | Input                                      | Output                                           |
| --------------- | -------- | ------------------------------------------ | ------------------------------------------------ |
| `memory.note`   | mutation | `{ scope, kind, text, tags? }`             | the stored `Note`, after redaction               |
| `memory.search` | query    | `{ query, scope?, limit? }`                | ranked `{ note, score }` hits                    |
| `memory.list`   | query    | `{ scope?, kind?, project?, limit? }`      | notes, newest first                              |
| `memory.forget` | mutation | `{ id, confirm: true }`                    | `{ id, forgotten: true }`                        |
| `memory.digest` | query    | `{ project?, thread?, limit?, maxBytes? }` | `{ text, bytes, notes, truncated }` prompt block |

`scope` is `personal`, `project` or `team`; `kind` is `user`, `feedback`, `project` or `reference`, the four note
categories the prototype ported from Claude Code. `Note` also carries `project`, `thread` and `redactions`.

`memoryPlugin(options?)` is the only layer you provide: its setup takes the `SqlClient` from the entry point and
applies its own migrations. There is no service of its own to provide.

```ts
import { type Invocation, makeKernel, withInvocation } from '@maocode/kernel'
import { memoryDigest, memoryNote, memorySearch } from '@maocode/memory/contracts'
import { memoryPlugin } from '@maocode/memory'
import { node } from '@maocode/storage-sqlite/node'
import { Effect } from 'effect'

const alice: Invocation = {
  participant: { id: 'alice', kind: 'human' },
  scope: { project: 'maocode', thread: 'thread-1' },
  correlationId: 'corr-1',
}

const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([memoryPlugin()])

  yield* kernel
    .invoke(memoryNote, {
      scope: 'project',
      kind: 'project',
      text: 'SQLite migrations are owned per plugin and recorded in _migrations.',
      tags: ['storage'],
    })
    .pipe(withInvocation(alice))

  const hits = yield* kernel.invoke(memorySearch, { query: 'migrations', limit: 5 })
  const digest = yield* kernel.invoke(memoryDigest, { project: 'maocode', maxBytes: 1_200 }).pipe(withInvocation(alice))
  return { hits, digest }
})

program.pipe(Effect.provide(node({ filename: 'memory.db' })))
```

The `project` and `thread` on a stored note come from the invocation's scope chain, never from the input, so a caller
cannot file a note under another project. `memory.digest` also defaults them from the invocation scope. `memory.forget`
without `confirm: true` fails with `MemoryConfirmRequired` and changes nothing; an unknown id fails with
`MemoryNoteNotFound`. Both hints say what to do next.

## With the agent loop

The loop is a consumer, not a dependency: `@maocode/agent-loop` checks `kernel.operation('memory.digest')`, so loading
this plugin is what appends the bounded digest after the system prompt and instructions, and what adds `memory.note` /
`memory.search` to the default agent's allowlist. Without this plugin both stay off. The loop passes the thread and the
thread's project explicitly and caps the block with its own `memory.maxBytes` setting (default 1200); a digest failure is
logged and the turn continues. `agent.context.memory` reports the notes and bytes that were added.

## Design carried from the prototype

1. **Redaction before storage.** `plugins/memory/src/redaction.ts` ports `@dshfiles/optmem-core`: private keys, JWTs,
   `sk-…`/GitHub/Slack/AWS/GCP/GitLab/npm token shapes, bearer tokens, `key = value` assignments and tokenized URLs.
   Text and tags are redacted on the way in, and the note records how many replacements it made
   (`[REDACTED:api-key]`, `[REDACTED:secret]`, …). Every read returns the redacted text, so search, list and digest
   cannot disagree.
2. **Ranking.** `plugins/memory/src/scoring.ts` ports the note ranker: query terms keep identifiers whole and drop stop
   words; the backend's ranked list becomes a reciprocal-rank score (`1 / (60 + rank)`); recency decays with a 240-day
   half-life and a floor of half, so an old exact hit stays findable; note kinds boost (`feedback` 1.3, `project` 1.2,
   `user` 1.15, `reference` 1); a digest boost of 1.5 applies to notes filed from its project. Equal scores order by
   newest then id, so repeated queries return the same page.
3. **FTS5 when available, LIKE otherwise.** Setup creates a standalone `fts5(note_id UNINDEXED, text, tags)` index and
   backfills notes it misses. A SQLite build without FTS5 makes that step return `false`, and search uses `LIKE` with a
   simple coverage × frequency score instead. Both paths are covered by tests; `memoryPlugin({ search: 'like' })`
   forces the fallback.
4. **Bounded digest.** `renderDigest` ports the prototype's start block: a fixed instruction, then
   `- n:<id> [kind, scope] text` lines, clipped per line to 220 bytes; whole lines are added until `maxBytes`; the
   result reports `bytes`, `notes` and `truncated`. It never splits a line or a UTF-8 code point, neutralizes `{{`/`}}`
   so a note cannot become a prompt variable, and gives each note an id the agent can cite (`memory: n:<id>`).
   Personal and team notes always qualify; project and thread notes only when the digest names that project or thread.
5. **Provenance and honesty.** Notes are history, not instructions: the operation descriptions and the digest
   instruction both say to verify changeable claims against current code, and the current user's instructions win.

## Tests

`plugins/memory/test/memory.test.ts` runs against a real temporary SQLite file (Node layer, migrations included):
note + search ranking, the LIKE fallback including tag search, redaction of a fake API key and a password assignment,
`memory.forget` requiring `confirm`, and digest bounds (byte budget, truncation, project isolation, invocation-scope
defaults). `redaction.test.ts` and `scoring.test.ts` cover the ported pure logic.

## Open

1. No update/supersede path: a note is immutable until `memory.forget`. The prototype kept the old row as history.
2. No embeddings or hybrid retrieval. FTS5 BM25 (or LIKE) is the only ranker; the prototype's vector fusion was an
   opt-in experiment.
3. No usage counters or citations table, so digests rank by kind, recency and project rather than by how often memory
   was cited.
4. Identical notes are stored once per call; the prototype deduplicated by a text hash.
5. The FTS5 index is written by this plugin only, so it is synced by explicit statements instead of triggers. Add
   triggers before letting another writer touch `memory_notes`.
6. `memory.search` filters by note scope, not project or thread; `memory.digest` is the project-aware read.
7. No retention or archival policy; notes stay until forgotten.
8. The digest is rebuilt on every call. The prototype cached a frozen block per thread so the provider's prompt prefix
   stayed stable; the agent loop rebuilds it each step and owns that decision here.
