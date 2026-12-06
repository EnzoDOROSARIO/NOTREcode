import { defineOperation } from '@maocode/kernel'
import { Thread, ThreadArchived, ThreadNotFound, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Millis = Count.annotate({ description: 'Epoch milliseconds.' })

/**
 * Where sessions come from: other tools' local session files (`claude` = Claude Code, `codex`, `opencode`, `pi`, `dsh`) and
 * maocode's own threads (`maocode`). Other tools' directories are read only after the user enables their source.
 */
export const sessionSources = ['claude', 'codex', 'opencode', 'pi', 'dsh', 'maocode'] as const
export const SessionSource = Schema.Literals(sessionSources)
export type SessionSource = typeof SessionSource.Type

const SourceSettings = Schema.Struct({
  /** Default for the source until the user enables or disables it (`sessions.enable`). */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Extra directories to read for this source (for example a Claude Code profile outside the defaults). */
  roots: Schema.optionalKey(Schema.Array(Schema.String)),
})

export const SessionsSettings = Schema.Struct({
  /** Per source (Claude Code, Codex, opencode, pi, DSH, maocode threads): whether it is indexed, and extra directories to read. */
  sources: Schema.optionalKey(
    Schema.Struct({
      claude: Schema.optionalKey(SourceSettings),
      codex: Schema.optionalKey(SourceSettings),
      opencode: Schema.optionalKey(SourceSettings),
      pi: Schema.optionalKey(SourceSettings),
      dsh: Schema.optionalKey(SourceSettings),
      maocode: Schema.optionalKey(SourceSettings),
    }).annotate({ description: 'Per source (Claude Code, Codex, opencode, pi, DSH, maocode threads): whether it is indexed, and extra directories to read.' }),
  ),
  /** The user home the default directories are under. Default `HOME`. */
  home: Schema.optionalKey(Schema.String).annotate({ description: 'The user home the default directories are under. Default `HOME`.' }),
  /** Sessions written per bulk batch; a waiting search runs between batches. Default 20. */
  batchSize: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
    description: 'Sessions written per bulk batch; a waiting search runs between batches. Default 20.',
  }),
  indexMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1440 }))).annotate({
    description:
      'Bring the archive up to date every N minutes (sessions.index over the enabled sources, only changed files are read). Off by default: it reads local session files on a timer.',
  }),
})
export type SessionsSettings = typeof SessionsSettings.Type

export const SourceStatus = Schema.Struct({
  source: SessionSource,
  enabled: Schema.Boolean,
  /** Directories read for this source, the user's own and every AI-account profile's; empty for `maocode`. */
  roots: Schema.Array(Schema.String),
  /** Sessions in the index. */
  sessions: Count,
  lastIndexedAt: Schema.NullOr(Millis),
  /** What to do next: enable it, index it, or nothing. */
  hint: Schema.String,
})
export type SourceStatus = typeof SourceStatus.Type

export const SessionSummary = Schema.Struct({
  /** `<source>:<id the tool gave it>`; what `sessions.show` and `sessions.import` take. */
  id: Schema.String,
  source: SessionSource,
  title: Schema.String,
  /** The directory the session ran in, when the tool records it. */
  cwd: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Millis),
  updatedAt: Millis,
  messages: Count,
  /** The raw file (the source of truth the index is rebuilt from); null for maocode threads. */
  path: Schema.NullOr(Schema.String),
})
export type SessionSummary = typeof SessionSummary.Type

export const SessionRole = Schema.Literals(['user', 'assistant', 'tool'])
export type SessionRole = typeof SessionRole.Type

export const SessionMessage = Schema.Struct({
  seq: Count,
  role: SessionRole,
  /** Redacted (credential shapes, bearer tokens, `key=value` secrets) before it leaves the plugin. */
  text: Schema.String,
  at: Schema.NullOr(Millis),
})
export type SessionMessage = typeof SessionMessage.Type

export const IndexReport = Schema.Struct({
  /** Session files (or threads) looked at. */
  scanned: Count,
  /** Parsed and written because they were new or changed (by modification time and size). */
  indexed: Count,
  unchanged: Count,
  /** Gone from disk (or from a disabled source) and dropped from the index. */
  removed: Count,
  /** Files in a format this plugin cannot read (compressed `.jsonl.zst` Codex rollouts). */
  unsupported: Count,
  failed: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
})
export type IndexReport = typeof IndexReport.Type

export class SessionNotFound extends Schema.TaggedError<SessionNotFound>()('SessionNotFound', { id: Schema.String, hint: Schema.String }) {}

export class SessionsStorageFailure extends Schema.TaggedError<SessionsStorageFailure>()('SessionsStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class SessionImportUnsupported extends Schema.TaggedError<SessionImportUnsupported>()('SessionImportUnsupported', {
  id: Schema.String,
  hint: Schema.String,
}) {}

export const sessionsSources = defineOperation({
  id: 'sessions.sources',
  kind: 'query',
  description:
    'The session archive sources (Claude Code, Codex, opencode, pi, DSH and maocode threads): whether each is enabled, the directories it reads, and how many sessions are indexed. Reads nothing outside the index.',
  input: Schema.Struct({}),
  output: Schema.Struct({
    sources: Schema.Array(SourceStatus),
    enabledExternal: Count,
    /** Sessions of other tools in the index. */
    indexedExternal: Count,
    /** Sessions of other tools imported as threads (sessions.import, sessions.importRecent). */
    importedExternal: Count,
  }),
  error: SessionsStorageFailure,
})

export const sessionsEnable = defineOperation({
  id: 'sessions.enable',
  kind: 'mutation',
  description:
    "Enables (or with `enabled: false` disables and forgets) one archive source. Another tool's session directory is never read until its source is enabled. Runs only when the user asked.",
  input: Schema.Struct({ source: SessionSource, enabled: Schema.Boolean }),
  output: SourceStatus,
  error: SessionsStorageFailure,
})

export const sessionsIndex = defineOperation({
  id: 'sessions.index',
  kind: 'mutation',
  description:
    'Brings the session search index up to date with the enabled sources: only files whose modification time or size changed are read again; `rebuild: true` drops the index and reads everything (the raw files are the source of truth). Interactive searches run ahead of it. Reads local files only. Runs only when the user asked.',
  input: Schema.Struct({ source: Schema.optionalKey(SessionSource), rebuild: Schema.optionalKey(Schema.Boolean) }),
  output: IndexReport,
  error: SessionsStorageFailure,
})

export const SearchHit = Schema.Struct({
  session: SessionSummary,
  /** One redacted line around the best match. */
  snippet: Schema.String,
  /** Indexed messages that matched. */
  matches: Count,
  /** Distinct query words found in the session. */
  words: Count,
})
export type SearchHit = typeof SearchHit.Type

export const sessionsSearch = defineOperation({
  id: 'sessions.search',
  kind: 'query',
  description:
    'Full-text search over archived sessions of Claude Code, Codex, opencode, pi, DSH and maocode threads: sessions matching more query words first, then by relevance (BM25), then newest. Snippets are redacted. `indexing` says a bulk index is still running.',
  input: Schema.Struct({
    query: Schema.NonEmptyString,
    source: Schema.optionalKey(SessionSource),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  output: Schema.Struct({ hits: Schema.Array(SearchHit), indexing: Schema.Boolean }),
  error: SessionsStorageFailure,
})

export const sessionsShow = defineOperation({
  id: 'sessions.show',
  kind: 'query',
  description: 'One archived session read from its raw file (or thread): its summary and a page of redacted messages.',
  input: Schema.Struct({
    id: Schema.String,
    offset: Schema.optionalKey(Count),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  output: Schema.Struct({ session: SessionSummary, messages: Schema.Array(SessionMessage), next: Schema.NullOr(Count) }),
  error: Schema.Union([SessionNotFound, SessionsStorageFailure, ThreadNotFound, ThreadsStorageFailure]),
})

export const sessionsImport = defineOperation({
  id: 'sessions.import',
  kind: 'mutation',
  description:
    'Imports an external session (Claude Code, Codex, opencode, pi) as a maocode thread through threads.import: user and assistant text, tool calls and results as typed parts, redacted, tool output clipped at 32 000 characters, the original timestamps. Importing the same session again returns the thread it made, unless `again: true`. The raw file is not changed. Runs only when the user asked.',
  input: Schema.Struct({
    id: Schema.String,
    again: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Import a second copy even when this session was already imported.' }),
  }),
  output: Thread,
  error: Schema.Union([SessionNotFound, SessionImportUnsupported, SessionsStorageFailure, ThreadNotFound, ThreadArchived, ThreadsStorageFailure]),
})

export const sessionsImportRecent = defineOperation({
  id: 'sessions.importRecent',
  kind: 'mutation',
  description:
    'Imports the newest sessions of other tools that were never imported as threads, newest file first, reading only the files it needs (an indexed unchanged file is known from its row) instead of indexing the whole archive. Runs only when the user asked.',
  input: Schema.Struct({
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
    source: Schema.optionalKey(SessionSource),
  }),
  output: Schema.Struct({ imported: Schema.Array(Schema.Struct({ session: Schema.String, thread: Thread })) }),
  error: Schema.Union([SessionNotFound, SessionImportUnsupported, SessionsStorageFailure, ThreadNotFound, ThreadArchived, ThreadsStorageFailure]),
})

export const operations = [sessionsSources, sessionsEnable, sessionsIndex, sessionsSearch, sessionsShow, sessionsImport, sessionsImportRecent] as const
