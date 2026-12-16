import { InstallationDirectories } from '@notrecode/runtime-contracts/installation-directories'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { BacklogImportFailure, type Priority } from './contracts.ts'

/**
 * Reads DSH's backlog database (`$DSH_HOME/plugins/backlog/backlog.db`, tables `items` and `aliases`) read only, mapped
 * to what this backlog stores: the item as JSON with its title, body, status, priority, tags, URL links and dates.
 * DSH's own links to threads, revisions, workspaces and other DSH items name things this installation does not have, so
 * only URL links travel; `b:<ref>` tokens inside a body are rewritten (`dsh#<ref>`) so they never become links to
 * unrelated items here.
 */
const DshItem = Schema.Struct({
  id: Schema.Number,
  ref: Schema.optionalKey(Schema.String),
  title: Schema.String,
  body: Schema.String,
  kind: Schema.String,
  status: Schema.String,
  project: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  links: Schema.Array(Schema.Struct({ type: Schema.String, target: Schema.String })),
  createdAt: Schema.Number,
  lastActivityAt: Schema.Number,
  priority: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
type DshItem = typeof DshItem.Type

const DshRow = Schema.Struct({
  item_id: Schema.String,
  status: Schema.String,
  last_activity_at: Schema.Number,
  item: Schema.String,
})
const DshAlias = Schema.Struct({ alias: Schema.String, item_id: Schema.String, kind: Schema.String })
const DshTable = Schema.Struct({ name: Schema.String })
const DshCount = Schema.Struct({ total: Schema.Number })

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(DshRow))
const decodeAliases = Schema.decodeUnknownEffect(Schema.Array(DshAlias))
const decodeTables = Schema.decodeUnknownEffect(Schema.Array(DshTable))
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(DshCount))
const decodeDshItem = Schema.decodeUnknownOption(Schema.fromJsonString(DshItem))

export interface ImportedBacklogRecord {
  /** DSH's own item id (its ULID), the import key. */
  readonly sourceId: string
  /** DSH's short reference or legacy number, for provenance text. */
  readonly ref: string
  readonly title: string
  readonly body: string
  /** DSH's status (`inbox`, `todo`, `doing`, `done`, `dropped`); the backlog maps it to its own columns. */
  readonly dshStatus: string
  readonly priority: Priority
  readonly tags: ReadonlyArray<string>
  readonly links: ReadonlyArray<{ readonly type: 'url'; readonly target: string }>
  readonly createdAt: number
  readonly lastActivityAt: number
}

interface DshBacklogRead {
  /** Items the source database holds (not deleted), before `ids` narrowing. */
  readonly total: number
  readonly records: ReadonlyArray<ImportedBacklogRecord>
  /** Named `ids` that matched no item. */
  readonly missing: ReadonlyArray<string>
}

const failure = (message: string, hint: string) => new BacklogImportFailure({ message, hint })

/** Where DSH keeps its backlog database unless `DSH_HOME` says otherwise. */
export const defaultDshBacklogPath = Effect.gen(function* () {
  const env = yield* InstallationDirectories.environment
  const maybePath = yield* Effect.serviceOption(Path.Path)
  if (maybePath._tag === 'None') {
    return yield* failure('the path service is unavailable in this process', 'Pass `path` with the DSH backlog database.')
  }
  const path = maybePath.value
  // `harnessesOf` finds DSH's home from `DSH_HOME` or the person's home alone; the platform argument only picks the
  // XDG/AppData layout of directories this path never uses.
  const home = InstallationDirectories.harnessesOf({ env, platform: 'unix', path }).dsh
  if (home === undefined) {
    return yield* failure('DSH home is unknown: neither DSH_HOME nor HOME is set', 'Pass `path` with the DSH backlog database, or set DSH_HOME.')
  }

  return path.join(home, 'plugins', 'backlog', 'backlog.db')
})

/** DSH's priority when this backlog has it, else `none` (a missing priority is none). */
const priorityOf = (raw: string | null | undefined): Priority => (raw === 'urgent' || raw === 'high' || raw === 'medium' || raw === 'low' ? raw : 'none')

/** A tag a backlog item accepts (`^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,39}$`), or `undefined` when nothing usable is left. */
const tagOf = (raw: string): string | undefined => {
  const cleaned = raw
    .trim()
    .replace(/\s+/gu, '-')
    .replace(/[^\p{L}\p{N}._/-]/gu, '')
    .replace(/^[._/-]+/u, '')
    .slice(0, 40)
  return /^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,39}$/u.test(cleaned) ? cleaned : undefined
}

const iso = (at: number) => new Date(at).toISOString().slice(0, 10)

/** DSH `b:<ref>` tokens are DSH ids: rewritten so they stay readable and never match an item id here. */
const neutralizeRefs = (text: string) => text.replace(/(?<![\w/])b:([0-9A-Za-z]{4,5})(?!\w)/gu, 'dsh#$1')

const titleOf = (raw: string) => raw.trim().slice(0, 200)

/** The body as stored: DSH refs neutralized, the provenance line appended, bounded to the contract's 20 000 bytes. */
const bodyOf = (item: DshItem, ref: string, sourceId: string, dshStatus: string) => {
  const provenance = `Imported from dshfiles backlog #${ref} (${sourceId}) — status ${dshStatus} on ${iso(item.createdAt)}, last activity ${iso(item.lastActivityAt)}.`
  const prefix = neutralizeRefs(item.body.trimEnd())
  const room = 20_000 - provenance.length - 2
  const clipped = prefix.length > room ? `${prefix.slice(0, Math.max(0, room - 1)).trimEnd()}…` : prefix
  return clipped === '' ? provenance : `${clipped}\n\n${provenance}`
}

const recordOf = (input: { row: typeof DshRow.Type; item: DshItem; ref: string }): ImportedBacklogRecord => {
  const tags: Array<string> = []
  const pushTag = (tag: string | undefined) => {
    if (tag !== undefined && tag !== '' && !tags.includes(tag) && tags.length < 20) tags.push(tag)
  }
  pushTag('dshfiles')
  pushTag(tagOf(`dsh-${input.ref}`))
  for (const tag of input.item.tags) pushTag(tagOf(tag))
  const urls = new Set<string>()
  for (const link of input.item.links) {
    if (link.type === 'url' && link.target !== '' && urls.size < 20) urls.add(link.target)
  }
  return {
    sourceId: input.row.item_id,
    ref: input.ref,
    title: titleOf(input.item.title),
    body: bodyOf(input.item, input.ref, input.row.item_id, input.item.status),
    dshStatus: input.row.status,
    priority: priorityOf(input.item.priority),
    tags,
    links: [...urls].map(target => ({ type: 'url' as const, target })),
    createdAt: input.item.createdAt,
    lastActivityAt: input.item.lastActivityAt,
  }
}

const aliasRank = (kind: string) => {
  switch (kind) {
    case 'short':
      return 0
    case 'legacy':
      return 1
    case 'key':
      return 2
    default:
      return 3
  }
}

/** Reads the source database's non-deleted items, narrowed to `ids` (item id, DSH ref, legacy number) when named. */
export const readDshBacklog = (input: { readonly path: string; readonly ids?: ReadonlyArray<string> | undefined }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const tables = yield* sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('items', 'aliases')`
    const names = new Set((yield* Effect.orDie(decodeTables(tables))).map(row => row.name))
    const missingTables = ['items', 'aliases'].filter(name => !names.has(name))
    if (missingTables.length > 0) {
      return yield* failure(
        `${input.path} is not a DSH backlog database (missing table${missingTables.length === 1 ? '' : 's'} ${missingTables.join(', ')})`,
        'Pass the path of the DSH backlog database (usually <DSH_HOME>/plugins/backlog/backlog.db).',
      )
    }
    const total = (yield* Effect.orDie(decodeCounts(yield* sql`SELECT COUNT(*) AS total FROM items WHERE deleted = 0`)))[0]?.total ?? 0
    const aliases = new Map<string, string>()
    const ranks = new Map<string, number>()
    for (const alias of yield* Effect.orDie(decodeAliases(yield* sql`SELECT alias, item_id, kind FROM aliases`))) {
      const rank = aliasRank(alias.kind)
      const known = ranks.get(alias.item_id)
      if (known === undefined || rank < known) {
        ranks.set(alias.item_id, rank)
        aliases.set(alias.item_id, alias.alias)
      }
    }
    const rows = yield* Effect.orDie(
      decodeRows(yield* sql`SELECT item_id, status, last_activity_at, item FROM items WHERE deleted = 0 ORDER BY last_activity_at ASC, item_id ASC`),
    )
    const all: Array<ImportedBacklogRecord> = []
    for (const row of rows) {
      const parsed = decodeDshItem(row.item)
      if (parsed._tag === 'None') continue
      const item = parsed.value
      const ref = aliases.get(row.item_id) ?? item.ref ?? String(item.id)
      all.push(recordOf({ row, item, ref }))
    }
    const wanted = input.ids
    if (wanted === undefined) return { total, records: all, missing: [] } satisfies DshBacklogRead
    const wantedSet = new Set(wanted)
    const matched = new Set<string>()
    const records = all.filter(record => {
      const hit = wantedSet.has(record.sourceId) || wantedSet.has(record.ref)
      if (hit) matched.add(wantedSet.has(record.sourceId) ? record.sourceId : record.ref)
      return hit
    })
    const missing = wanted.filter(id => !matched.has(id) && !records.some(record => record.sourceId === id || record.ref === id))

    return { total, records, missing } satisfies DshBacklogRead
  }).pipe(
    Effect.provide(SqlitePlatform.open({ filename: input.path, readonly: true })),
    Effect.mapError(error =>
      error instanceof BacklogImportFailure
        ? error
        : failure(
            `could not read the DSH backlog database at ${input.path}: ${error.message}`,
            'Check the path, or start DSH once so it writes its backlog database.',
          ),
    ),
  )
