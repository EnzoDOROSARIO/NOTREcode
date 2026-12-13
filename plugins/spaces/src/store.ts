import type { Migration } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type PageRevision,
  type SpaceLink,
  type PageSummary,
  RevisionKind,
  type RevisionKind as RevisionKindType,
  type SpaceScopeSummary,
  type SpaceSummary,
  SpacesStorageFailure,
} from './contracts.ts'
import { PageSearch } from './search.ts'

/**
 * Spaces in SQLite, following `@notrecode/storage-sqlite`: one migration set owned by this plugin. The tree, the revision
 * history, pins and backlinks are rows here; a page body is never stored in these tables, it lives in its drafts document
 * and only a checkpoint's text lands in `space_page_revisions`.
 *
 * The slug uniqueness index includes `IFNULL(parent_id, '')` because SQLite treats every NULL as distinct: without it two
 * root pages of one title would both insert.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-spaces',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE spaces (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            scope_kind TEXT NOT NULL,
            scope_ref TEXT,
            created_by TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          sql`CREATE TABLE space_pages (
            id TEXT PRIMARY KEY,
            space_id TEXT NOT NULL,
            parent_id TEXT,
            slug TEXT NOT NULL,
            title TEXT NOT NULL,
            position INTEGER NOT NULL,
            draft_id TEXT NOT NULL UNIQUE,
            text_cache TEXT NOT NULL DEFAULT '',
            created_by TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          sql`CREATE UNIQUE INDEX space_pages_slug ON space_pages (space_id, IFNULL(parent_id, ''), slug)`,
          sql`CREATE INDEX space_pages_by_space ON space_pages (space_id)`,
          sql`CREATE INDEX space_pages_by_parent ON space_pages (parent_id)`,
          // The revision history stores the text only, bounded per page by `maxRevisionsPerPage`.
          sql`CREATE TABLE space_page_revisions (
            page_id TEXT NOT NULL,
            rev INTEGER NOT NULL,
            at INTEGER NOT NULL,
            author TEXT NOT NULL,
            kind TEXT NOT NULL,
            text TEXT NOT NULL,
            PRIMARY KEY (page_id, rev)
          )`,
          // A thread pins a page into its agent's context (C5); the row exists from this migration so no later ALTER runs.
          sql`CREATE TABLE space_pins (
            thread TEXT NOT NULL,
            page_id TEXT NOT NULL,
            mode TEXT NOT NULL,
            pinned_by TEXT NOT NULL,
            at INTEGER NOT NULL,
            PRIMARY KEY (thread, page_id)
          )`,
          // Backlinks: which threads a page is linked from, and the message that says why (C5).
          sql`CREATE TABLE space_links (
            page_id TEXT NOT NULL,
            thread TEXT NOT NULL,
            message TEXT,
            at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX space_links_by_thread ON space_links (thread)`,
          sql`CREATE INDEX space_links_by_page ON space_links (page_id)`,
        ]),
      ),
    ),
  },
]

const Millis = Schema.Number
const Count = Schema.Number

const SpaceRow = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  scope_kind: Schema.Literals(['thread', 'project', 'team']),
  scope_ref: Schema.NullOr(Schema.String),
  created_by: Schema.String,
  created_at: Millis,
  updated_at: Millis,
})
type SpaceRow = typeof SpaceRow.Type

const PageRow = Schema.Struct({
  id: Schema.String,
  space_id: Schema.String,
  parent_id: Schema.NullOr(Schema.String),
  slug: Schema.String,
  title: Schema.String,
  position: Count,
  draft_id: Schema.String,
  text_cache: Schema.String,
  created_by: Schema.String,
  created_at: Millis,
  updated_at: Millis,
})
type PageRow = typeof PageRow.Type

const RevisionRow = Schema.Struct({ rev: Count, at: Millis, author: Schema.String, kind: RevisionKind, text: Schema.String })
type RevisionRow = typeof RevisionRow.Type

const HeadRow = Schema.Struct({ rev: Count, at: Millis, author: Schema.String })
const PinRow = Schema.Struct({ thread: Schema.String, page_id: Schema.String, mode: Schema.String, pinned_by: Schema.String, at: Millis })
type PinRow = typeof PinRow.Type
const InsertedRevision = Schema.Struct({ rev: Count })
const CountRow = Schema.Struct({ count: Schema.Number })

const decodeSpaces = Schema.decodeUnknownEffect(Schema.Array(SpaceRow))
const decodePages = Schema.decodeUnknownEffect(Schema.Array(PageRow))
const decodeRevisions = Schema.decodeUnknownEffect(Schema.Array(RevisionRow))
const decodeHeads = Schema.decodeUnknownEffect(Schema.Array(HeadRow))
const decodePins = Schema.decodeUnknownEffect(Schema.Array(PinRow))
const decodeInsertedRevisions = Schema.decodeUnknownEffect(Schema.Array(InsertedRevision))
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(CountRow))

const storageFailure = (cause: { readonly message: string }) =>
  new SpacesStorageFailure({
    message: `the spaces could not be read or written: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry; nothing partial is kept',
  })

const failStorage = (cause: { readonly message: string }) => Effect.fail(storageFailure(cause))

/** The bounds one plugin instance runs with; each is a config field, `plugin.ts` supplies the defaults. */
export interface SpaceBounds {
  readonly maxPages: number
  readonly maxRevisionsPerPage: number
}

const SPACE_COLUMNS = 'id, slug, title, scope_kind, scope_ref, created_by, created_at, updated_at'
const PAGE_COLUMNS = 'id, space_id, parent_id, slug, title, position, draft_id, text_cache, created_by, created_at, updated_at'

const toSpace = (row: SpaceRow): SpaceSummary => ({
  id: row.id,
  slug: row.slug,
  title: row.title,
  scope: { kind: row.scope_kind, ref: row.scope_ref },
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

/** The path of every page, from its space slug and its ancestors' slugs. A cycle in stored rows stops instead of hanging. */
const withPaths = (spaceSlug: string, rows: ReadonlyArray<PageRow>): ReadonlyArray<PageSummary> => {
  const byId = new Map(rows.map(row => [row.id, row]))
  const pathOf = (row: PageRow): string => {
    const segments = [row.slug]
    const seen = new Set([row.id])
    let parentId = row.parent_id
    while (parentId !== null && !seen.has(parentId)) {
      const parent = byId.get(parentId)
      if (parent === undefined) break
      seen.add(parentId)
      segments.unshift(parent.slug)
      parentId = parent.parent_id
    }
    return [...(spaceSlug.length > 0 ? [spaceSlug] : []), ...segments].join('/')
  }
  return rows
    .map(row => ({
      id: row.id,
      spaceId: row.space_id,
      parentId: row.parent_id,
      slug: row.slug,
      title: row.title,
      path: pathOf(row),
      position: row.position,
      draftId: row.draft_id,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
    .sort((first, second) => first.position - second.position || first.path.localeCompare(second.path))
}

export const makeStore = (options: { readonly sql: SqlClient.SqlClient; readonly bounds: SpaceBounds }) => {
  const { sql, bounds } = options

  const spaceRows = (ref: string) =>
    sql`SELECT ${sql.literal(SPACE_COLUMNS)} FROM spaces WHERE id = ${ref} OR slug = ${ref}`.pipe(Effect.flatMap(decodeSpaces), Effect.mapError(storageFailure))

  const readSpace = (ref: string) => Effect.map(spaceRows(ref), rows => rows[0])

  const readPages = (spaceId: string) =>
    sql`SELECT ${sql.literal(PAGE_COLUMNS)} FROM space_pages WHERE space_id = ${spaceId}`.pipe(Effect.flatMap(decodePages), Effect.mapError(storageFailure))

  const readPage = (id: string) =>
    sql`SELECT ${sql.literal(PAGE_COLUMNS)} FROM space_pages WHERE id = ${id}`.pipe(
      Effect.flatMap(decodePages),
      Effect.map(row => row[0]),
      Effect.mapError(storageFailure),
    )

  const pageById = (id: string): Effect.Effect<PageSummary | undefined, SpacesStorageFailure> =>
    Effect.gen(function* () {
      const row = yield* readPage(id)
      if (row === undefined) return undefined
      const space = yield* readSpace(row.space_id)

      if (space === undefined) return undefined
      return withPaths(space.slug, [...(yield* readPages(space.id))]).find(page => page.id === id)
    })

  return {
    /** One space by uuid or slug; undefined when nothing matches. */
    space: (ref: string): Effect.Effect<SpaceSummary | undefined, SpacesStorageFailure> =>
      Effect.map(readSpace(ref), row => (row === undefined ? undefined : toSpace(row))),
    /** Every space matching an optional scope, newest first. */
    list: (filter: {
      readonly kind?: 'thread' | 'project' | 'team' | undefined
      readonly ref?: string | undefined
    }): Effect.Effect<ReadonlyArray<SpaceSummary>, SpacesStorageFailure> => {
      const kind = filter.kind ?? null
      const ref = filter.ref ?? null
      return sql`SELECT ${sql.literal(SPACE_COLUMNS)} FROM spaces
        WHERE (${kind} IS NULL OR scope_kind = ${kind})
          AND (${ref} IS NULL OR scope_ref = ${ref})
        ORDER BY updated_at DESC, slug ASC`.pipe(
        Effect.flatMap(decodeSpaces),
        Effect.map(rows => rows.map(toSpace)),
        Effect.mapError(storageFailure),
      )
    },
    /** The slugs in use, so a new space can be given a unique one. */
    slugs: (): Effect.Effect<ReadonlyArray<string>, SpacesStorageFailure> =>
      sql`SELECT slug FROM spaces`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ slug: Schema.String })))),
        Effect.map(rows => rows.map(row => row.slug)),
        Effect.mapError(storageFailure),
      ),
    insertSpace: (input: {
      readonly id: string
      readonly slug: string
      readonly title: string
      readonly scope: SpaceScopeSummary
      readonly createdBy: string
      readonly at: number
    }): Effect.Effect<SpaceSummary, SpacesStorageFailure> =>
      Effect.gen(function* () {
        yield* sql`INSERT INTO spaces (id, slug, title, scope_kind, scope_ref, created_by, created_at, updated_at)
          VALUES (${input.id}, ${input.slug}, ${input.title}, ${input.scope.kind}, ${input.scope.ref}, ${input.createdBy}, ${input.at}, ${input.at})`

        return { id: input.id, slug: input.slug, title: input.title, scope: input.scope, createdBy: input.createdBy, createdAt: input.at, updatedAt: input.at }
      }).pipe(Effect.catchTag('SqlError', failStorage)),
    deleteSpace: (id: string): Effect.Effect<void, SpacesStorageFailure> =>
      sql`DELETE FROM spaces WHERE id = ${id}`.pipe(Effect.asVoid, Effect.catchTag('SqlError', failStorage)),

    /** Every page of a space with its path, without any body. */
    pages: (space: SpaceSummary): Effect.Effect<ReadonlyArray<PageSummary>, SpacesStorageFailure> =>
      Effect.map(readPages(space.id), rows => withPaths(space.slug, rows)),
    page: (id: string): Effect.Effect<PageSummary | undefined, SpacesStorageFailure> => pageById(id),
    pageOfDraft: (draftId: string): Effect.Effect<PageSummary | undefined, SpacesStorageFailure> =>
      Effect.flatMap(
        sql`SELECT ${sql.literal(PAGE_COLUMNS)} FROM space_pages WHERE draft_id = ${draftId}`.pipe(
          Effect.flatMap(decodePages),
          Effect.map(rows => rows[0]),
          Effect.mapError(storageFailure),
        ),
        row => (row === undefined ? Effect.succeed(undefined) : pageById(row.id)),
      ),
    pageCount: (): Effect.Effect<number, SpacesStorageFailure> =>
      sql`SELECT COUNT(*) AS count FROM space_pages`.pipe(
        Effect.flatMap(decodeCounts),
        Effect.map(rows => rows[0]?.count ?? 0),
        Effect.mapError(storageFailure),
      ),
    /** The slugs already used among a page's siblings, for a unique new one. */
    siblingSlugs: (input: { readonly spaceId: string; readonly parentId: string | null }): Effect.Effect<ReadonlyArray<string>, SpacesStorageFailure> => {
      const branch =
        input.parentId === null
          ? sql`SELECT slug FROM space_pages WHERE space_id = ${input.spaceId} AND parent_id IS NULL`
          : sql`SELECT slug FROM space_pages WHERE space_id = ${input.spaceId} AND parent_id = ${input.parentId}`
      return branch.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ slug: Schema.String })))),
        Effect.map(rows => rows.map(row => row.slug)),
        Effect.mapError(storageFailure),
      )
    },
    nextPosition: (input: { readonly spaceId: string; readonly parentId: string | null }): Effect.Effect<number, SpacesStorageFailure> => {
      const branch =
        input.parentId === null
          ? sql`SELECT COALESCE(MAX(position), -1) + 1 AS count FROM space_pages WHERE space_id = ${input.spaceId} AND parent_id IS NULL`
          : sql`SELECT COALESCE(MAX(position), -1) + 1 AS count FROM space_pages WHERE space_id = ${input.spaceId} AND parent_id = ${input.parentId}`
      return branch.pipe(
        Effect.flatMap(decodeCounts),
        Effect.map(rows => rows[0]?.count ?? 0),
        Effect.mapError(storageFailure),
      )
    },
    insertPage: (input: {
      readonly id: string
      readonly spaceId: string
      readonly parentId: string | null
      readonly slug: string
      readonly title: string
      readonly position: number
      readonly draftId: string
      readonly text: string
      readonly createdBy: string
      readonly at: number
    }): Effect.Effect<void, SpacesStorageFailure> =>
      sql`INSERT INTO space_pages (id, space_id, parent_id, slug, title, position, draft_id, text_cache, created_by, created_at, updated_at)
        VALUES (${input.id}, ${input.spaceId}, ${input.parentId}, ${input.slug}, ${input.title}, ${input.position}, ${input.draftId}, ${input.text}, ${input.createdBy}, ${input.at}, ${input.at})`.pipe(
        Effect.asVoid,
        Effect.catchTag('SqlError', failStorage),
      ),
    updatePage: (input: {
      readonly id: string
      readonly title?: string | undefined
      readonly parentId?: string | null | undefined
      readonly slug?: string | undefined
      readonly position?: number | undefined
      readonly at: number
    }): Effect.Effect<void, SpacesStorageFailure> => {
      const at = input.at
      const id = input.id
      const title = input.title ?? null
      const slug = input.slug ?? null
      const position = input.position ?? null
      if (input.parentId === undefined)
        return sql`UPDATE space_pages SET title = COALESCE(${title}, title), slug = COALESCE(${slug}, slug), position = COALESCE(${position}, position), updated_at = ${at} WHERE id = ${id}`.pipe(
          Effect.asVoid,
          Effect.catchTag('SqlError', failStorage),
        )
      return sql`UPDATE space_pages SET title = COALESCE(${title}, title), slug = COALESCE(${slug}, slug), position = COALESCE(${position}, position), parent_id = ${input.parentId}, updated_at = ${at} WHERE id = ${id}`.pipe(
        Effect.asVoid,
        Effect.catchTag('SqlError', failStorage),
      )
    },
    /** The page and every page under it, deepest first, so a removal deletes children before their parent. */
    subtree: (id: string): Effect.Effect<ReadonlyArray<PageSummary>, SpacesStorageFailure> =>
      Effect.gen(function* () {
        const all = yield* sql`WITH RECURSIVE subtree(id) AS (
            SELECT id FROM space_pages WHERE id = ${id}
            UNION ALL
            SELECT p.id FROM space_pages p JOIN subtree s ON p.parent_id = s.id
          )
          SELECT ${sql.literal(PAGE_COLUMNS)} FROM space_pages WHERE id IN (SELECT id FROM subtree)`.pipe(
          Effect.flatMap(decodePages),
          Effect.mapError(storageFailure),
        )

        const spaceId = all[0]?.space_id
        if (spaceId === undefined) return []
        const summaries = withPaths('', all)
        // Deepest first: a parent is only removed once its children are gone, so a partial run leaves a valid tree.
        return [...summaries].sort((first, second) => second.path.split('/').length - first.path.split('/').length || first.position - second.position)
      }),
    /** Deletes every page of the list and its revisions, pins and links in one transaction. */
    deletePages: (ids: ReadonlyArray<string>): Effect.Effect<void, SpacesStorageFailure> =>
      ids.length === 0
        ? Effect.void
        : Effect.gen(function* () {
            yield* sql`DELETE FROM space_page_revisions WHERE ${sql.in('page_id', ids)}`
            yield* sql`DELETE FROM space_links WHERE ${sql.in('page_id', ids)}`
            yield* sql`DELETE FROM space_pins WHERE ${sql.in('page_id', ids)}`
            yield* sql`DELETE FROM space_pages WHERE ${sql.in('id', ids)}`
          }).pipe(sql.withTransaction, Effect.asVoid, Effect.catchTag('SqlError', failStorage)),
    /** Deletes a whole space's pages, revisions, pins and links, then the space, in one transaction. */
    deleteTree: (spaceId: string): Effect.Effect<void, SpacesStorageFailure> =>
      Effect.gen(function* () {
        yield* sql`DELETE FROM space_page_revisions WHERE page_id IN (SELECT id FROM space_pages WHERE space_id = ${spaceId})`
        yield* sql`DELETE FROM space_links WHERE page_id IN (SELECT id FROM space_pages WHERE space_id = ${spaceId})`
        yield* sql`DELETE FROM space_pins WHERE page_id IN (SELECT id FROM space_pages WHERE space_id = ${spaceId})`
        yield* sql`DELETE FROM space_pages WHERE space_id = ${spaceId}`
        yield* sql`DELETE FROM spaces WHERE id = ${spaceId}`
      }).pipe(sql.withTransaction, Effect.asVoid, Effect.catchTag('SqlError', failStorage)),

    /** Appends the next revision, refreshes the page's text cache and drops the revisions past the bound. */
    appendRevision: (input: {
      readonly pageId: string
      readonly at: number
      readonly author: string
      readonly kind: RevisionKindType
      readonly text: string
    }): Effect.Effect<PageRevision, SpacesStorageFailure> =>
      Effect.gen(function* () {
        const inserted = yield* sql`INSERT INTO space_page_revisions (page_id, rev, at, author, kind, text)
          SELECT ${input.pageId}, COALESCE(MAX(rev), 0) + 1, ${input.at}, ${input.author}, ${input.kind}, ${input.text}
          FROM space_page_revisions WHERE page_id = ${input.pageId}
          RETURNING rev`.pipe(Effect.flatMap(decodeInsertedRevisions), Effect.mapError(storageFailure))
        const rev = inserted[0]?.rev ?? 0
        yield* sql`UPDATE space_pages SET text_cache = ${input.text}, updated_at = ${input.at} WHERE id = ${input.pageId}`.pipe(Effect.mapError(storageFailure))
        yield* sql`DELETE FROM space_page_revisions WHERE page_id = ${input.pageId} AND rev <= ${rev - bounds.maxRevisionsPerPage}`.pipe(
          Effect.mapError(storageFailure),
        )

        return { rev, at: input.at, author: input.author, kind: input.kind, text: input.text }
      }).pipe(sql.withTransaction, Effect.catchTag('SqlError', failStorage)),
    revisions: (input: { readonly pageId: string; readonly limit: number }): Effect.Effect<ReadonlyArray<PageRevision>, SpacesStorageFailure> =>
      sql`SELECT rev, at, author, kind, text FROM space_page_revisions WHERE page_id = ${input.pageId} ORDER BY rev DESC LIMIT ${input.limit}`.pipe(
        Effect.flatMap(decodeRevisions),
        Effect.mapError(storageFailure),
      ),
    revision: (input: { readonly pageId: string; readonly rev: number }): Effect.Effect<PageRevision | undefined, SpacesStorageFailure> =>
      sql`SELECT rev, at, author, kind, text FROM space_page_revisions WHERE page_id = ${input.pageId} AND rev = ${input.rev}`.pipe(
        Effect.flatMap(decodeRevisions),
        Effect.map(rows => rows[0]),
        Effect.mapError(storageFailure),
      ),
    /** Pages whose title or cached body mentions every term, with their path and body: the search's prefilter. */
    search: (input: {
      readonly terms: ReadonlyArray<string>
      readonly spaceId: string | undefined
      readonly limit: number
    }): Effect.Effect<ReadonlyArray<{ readonly page: PageSummary; readonly text: string }>, SpacesStorageFailure> =>
      Effect.gen(function* () {
        const best = PageSearch.bestFirst(input.terms)
        const params: Array<string | number> = []
        for (const term of input.terms) params.push(PageSearch.likeOf(term), PageSearch.likeOf(term))
        if (input.spaceId !== undefined) params.push(input.spaceId)
        params.push(...best.params)
        const terms = input.terms.map(() => `(LOWER(title) LIKE ? ${PageSearch.likeEscape} OR LOWER(text_cache) LIKE ? ${PageSearch.likeEscape})`).join(' AND ')
        const scope = input.spaceId === undefined ? '' : ' AND space_id = ?'
        const rows = yield* decodePages(
          yield* sql.unsafe(`SELECT ${PAGE_COLUMNS} FROM space_pages WHERE ${terms}${scope} ORDER BY ${best.order} LIMIT ${input.limit}`, params),
        )
        const spaceIds = [...new Set(rows.map(row => row.space_id))]
        const read = yield* Effect.forEach(spaceIds, spaceId => Effect.map(readPages(spaceId), pages => ({ spaceId, pages })))
        const paths = new Map<string, PageSummary>()
        for (const group of read) {
          const space = yield* readSpace(group.spaceId)
          if (space === undefined) continue
          for (const page of withPaths(space.slug, group.pages)) paths.set(page.id, page)
        }

        return rows.flatMap(row => {
          const page = paths.get(row.id)
          return page === undefined ? [] : [{ page, text: row.text_cache }]
        })
      }).pipe(Effect.catchTag('SqlError', failStorage), Effect.catchTag('SchemaError', failStorage)),
    /** Pins one page into a thread's instructions, replacing the mode when it was already pinned. */
    pin: (input: {
      readonly thread: string
      readonly pageId: string
      readonly mode: string
      readonly pinnedBy: string
      readonly at: number
    }): Effect.Effect<void, SpacesStorageFailure> =>
      sql`INSERT INTO space_pins (thread, page_id, mode, pinned_by, at) VALUES (${input.thread}, ${input.pageId}, ${input.mode}, ${input.pinnedBy}, ${input.at})
        ON CONFLICT (thread, page_id) DO UPDATE SET mode = ${input.mode}, pinned_by = ${input.pinnedBy}, at = ${input.at}`.pipe(
        Effect.asVoid,
        Effect.catchTag('SqlError', failStorage),
      ),
    unpin: (input: { readonly thread: string; readonly pageId: string }): Effect.Effect<void, SpacesStorageFailure> =>
      sql`DELETE FROM space_pins WHERE thread = ${input.thread} AND page_id = ${input.pageId}`.pipe(Effect.asVoid, Effect.catchTag('SqlError', failStorage)),
    /** A thread's pins, oldest first. */
    pins: (thread: string): Effect.Effect<ReadonlyArray<PinRow>, SpacesStorageFailure> =>
      sql`SELECT thread, page_id, mode, pinned_by, at FROM space_pins WHERE thread = ${thread} ORDER BY at`.pipe(
        Effect.flatMap(decodePins),
        Effect.mapError(storageFailure),
      ),
    /** Records that a thread used a page; the same thread and message link once. */
    link: (input: {
      readonly pageId: string
      readonly thread: string
      readonly message: string | undefined
      readonly at: number
    }): Effect.Effect<void, SpacesStorageFailure> =>
      Effect.gen(function* () {
        yield* sql`DELETE FROM space_links WHERE page_id = ${input.pageId} AND thread = ${input.thread} AND message IS ${input.message ?? null}`
        yield* sql`INSERT INTO space_links (page_id, thread, message, at) VALUES (${input.pageId}, ${input.thread}, ${input.message ?? null}, ${input.at})`
      }).pipe(sql.withTransaction, Effect.asVoid, Effect.catchTag('SqlError', failStorage)),
    /** A page's backlinks, oldest first. */
    links: (pageId: string): Effect.Effect<ReadonlyArray<SpaceLink>, SpacesStorageFailure> =>
      sql`SELECT thread, message, at FROM space_links WHERE page_id = ${pageId} ORDER BY at, thread`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ thread: Schema.String, message: Schema.NullOr(Schema.String), at: Millis })))),
        Effect.mapError(storageFailure),
      ),
    /** The newest revision's position and author: what a checkpoint decision needs, read at most once per page per boot. */
    newestRevision: (pageId: string): Effect.Effect<{ readonly rev: number; readonly at: number; readonly author: string } | undefined, SpacesStorageFailure> =>
      sql`SELECT rev, at, author FROM space_page_revisions WHERE page_id = ${pageId} ORDER BY rev DESC LIMIT 1`.pipe(
        Effect.flatMap(decodeHeads),
        Effect.map(rows => rows[0]),
        Effect.mapError(storageFailure),
      ),
  }
}
