import { CurrentInvocation } from '@notrecode/kernel/invocation'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import type { Migration } from '@notrecode/storage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { SqlError } from 'effect/sql/SqlError'
import {
  type Board,
  BoardDeleted,
  BoardInputInvalid,
  boardNotFound,
  BoardStorageFailure,
  BoardSummary,
  type Scene,
  Scene as SceneSchema,
  StaleBoardRevision,
  type whiteboardCreate,
  type whiteboardDraw,
  type whiteboardList,
  type whiteboardUpdate,
} from './contracts.ts'
import { SceneModel } from './scene.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * Boards in this plugin's own SQLite table. Ported from `@dshfiles/whiteboard` `src/store.ts` and `src/migrations.ts`
 * (MIT): one row per board, the scene as JSON, a revision every write must name, and a soft delete that keeps the scene
 * until the board is restored. Delta: a board is scoped to a project and/or a thread (upstream: a project path), and
 * there is no queued Mermaid/skeleton source because drawing happens on the server.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-whiteboard-boards',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE whiteboard_boards (
            id TEXT PRIMARY KEY,
            project TEXT,
            thread TEXT,
            title TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision > 0),
            scene_json TEXT NOT NULL,
            element_count INTEGER NOT NULL CHECK (element_count >= 0),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER
          )`,
          sql`CREATE INDEX whiteboard_boards_by_project ON whiteboard_boards (project, deleted_at, updated_at DESC)`,
          sql`CREATE INDEX whiteboard_boards_by_thread ON whiteboard_boards (thread, deleted_at, updated_at DESC)`,
        ]),
      ),
    ),
  },
  {
    // A board drawn together keeps its shapes in a shared panel; `scene_json` is then empty and the drawing it had moves
    // to `original_json`, for this board alone. An older version of the plugin that opens such a board reports a storage
    // error instead of showing an old drawing or saving over the new one.
    id: '002-whiteboard-shared',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([sql`ALTER TABLE whiteboard_boards ADD COLUMN original_json TEXT`, sql`ALTER TABLE whiteboard_boards ADD COLUMN copied_at INTEGER`]),
      ),
    ),
  },
]

const Row = Schema.Struct({
  id: Schema.String,
  project: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  title: Schema.String,
  revision: Schema.Number,
  element_count: Schema.Number,
  created_at: Schema.Number,
  updated_at: Schema.Number,
  deleted_at: Schema.NullOr(Schema.Number),
})
type Row = typeof Row.Type
const SceneRow = Schema.Struct({ ...Row.fields, scene_json: Schema.String, copied_at: Schema.NullOr(Schema.Number) })

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodeSceneRows = Schema.decodeUnknownEffect(Schema.Array(SceneRow))
const decodeCopiedRows = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ ...Row.fields, copied: Schema.Int })))
/** Stored rows go through the contract, so a hand-edited or half-written row cannot enter the domain. */
const decodeSummary = Schema.decodeUnknownEffect(BoardSummary)
const decodeScene = Schema.decodeUnknownEffect(Schema.fromJsonString(SceneSchema))
const encodeScene = Schema.encodeEffect(Schema.fromJsonString(SceneSchema))

const storageFailure = (cause: { readonly message: string }) =>
  new BoardStorageFailure({
    message: `the whiteboard store could not complete this request: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry; stored boards are unchanged',
  })
/** A SQL or stored-row decode failure becomes a storage failure; a domain error passes through untouched. */
const isStoreError = (error: unknown): error is SqlError | Schema.SchemaError => error instanceof SqlError || Schema.isSchemaError(error)
const asStorageFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error: E): error is Extract<E, SqlError | Schema.SchemaError> => isStoreError(error),
    error => Effect.fail(storageFailure(error)),
  )

const summaryOf = (row: Row) =>
  decodeSummary({
    id: row.id,
    title: row.title,
    project: row.project,
    thread: row.thread,
    revision: row.revision,
    elementCount: row.element_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  })

const stale = (currentRevision: number) =>
  new StaleBoardRevision({
    currentRevision,
    message: `this whiteboard changed since it was read (now revision ${String(currentRevision)})`,
    hint: 'read the board again and reapply the change to the current scene',
  })
const deleted = () => new BoardDeleted({ message: 'this whiteboard is in Recently deleted', hint: 'restore it with whiteboard.restore before editing it' })
const tooLarge = (limit: number) =>
  new BoardInputInvalid({
    message: `the scene exceeds the ${String(Math.round(limit / 1024))} KiB a whiteboard can store`,
    hint: 'remove or crop images, or split the drawing across boards, then retry',
  })

type ListInput = typeof whiteboardList.input.Type
type CreateInput = typeof whiteboardCreate.input.Type
type UpdateInput = typeof whiteboardUpdate.input.Type
type DrawInput = typeof whiteboardDraw.input.Type

/** A board as it is stored: its row, and whether its drawing was copied into its shared panel. */
export interface StoredBoard {
  readonly summary: BoardSummary
  readonly copied: boolean
}

const drawnTogether = () =>
  new BoardInputInvalid({
    message: 'this whiteboard is drawn together in its panel now, and this version cannot change it from here',
    hint: 'open it in the Whiteboards panel and change it there',
  })

export const makeBoards = Effect.fnUntraced(function* (options: {
  readonly maxSceneBytes: number
  /** The drawing of a board that was copied into its shared panel. */
  readonly sharedScene: (board: BoardSummary) => Effect.Effect<Scene, BoardStorageFailure, Kernel>
}) {
  const sql = yield* SqlClient.SqlClient

  const encodeBounded = Effect.fnUntraced(function* (scene: Scene) {
    const json = yield* encodeScene(scene)
    if (new TextEncoder().encode(json).byteLength > options.maxSceneBytes) return yield* tooLarge(options.maxSceneBytes)

    return json
  })

  const load = Effect.fnUntraced(function* (id: string) {
    const [row] = yield* decodeSceneRows(yield* sql`SELECT * FROM whiteboard_boards WHERE id = ${id}`)
    if (row === undefined) return yield* boardNotFound()

    return row
  })

  /** One revision-checked replacement; the `WHERE revision` makes a concurrent writer lose cleanly. */
  const replace = Effect.fnUntraced(function* (change: {
    readonly row: Row
    readonly expectedRevision: number
    readonly title: string
    readonly scene: Scene
    readonly deletedAt: number | null
  }) {
    const sceneJson = yield* encodeBounded(change.scene)
    const now = yield* Clock.currentTimeMillis
    const updated = yield* sql`UPDATE whiteboard_boards SET title = ${change.title}, scene_json = ${sceneJson},
      element_count = ${SceneModel.liveCount(change.scene.elements)}, deleted_at = ${change.deletedAt}, revision = revision + 1, updated_at = ${now}
      WHERE id = ${change.row.id} AND revision = ${change.expectedRevision} RETURNING id`
    if (updated.length !== 1) return yield* stale((yield* load(change.row.id)).revision)
    return yield* summaryOf(yield* load(change.row.id))
  })

  const checkedForWrite = Effect.fnUntraced(function* (id: string, expectedRevision: number | undefined) {
    const row = yield* load(id)
    if (row.deleted_at !== null) return yield* deleted()
    if (row.copied_at !== null) return yield* drawnTogether()
    if (expectedRevision !== undefined && row.revision !== expectedRevision) return yield* stale(row.revision)

    return { row, scene: yield* decodeScene(row.scene_json) }
  })

  const list = Effect.fn('whiteboard list')(function* (input: ListInput) {
    const scope = (yield* CurrentInvocation).scope
    const explicit = input.project !== undefined || input.thread !== undefined
    const project = explicit ? (input.project ?? null) : (scope.project ?? null)
    const thread = explicit ? (input.thread ?? null) : (scope.thread ?? null)
    const includeDeleted = input.includeDeleted === true ? 1 : 0
    const anyScope = project === null && thread === null ? 1 : 0
    // Explicit filters intersect; the caller's own scope is a union (its thread's boards and its project's boards).
    const match = explicit ? 1 : 0
    const rows = yield* decodeRows(
      yield* sql`SELECT id, project, thread, title, revision, element_count, created_at, updated_at, deleted_at FROM whiteboard_boards
        WHERE (${includeDeleted} = 1 OR deleted_at IS NULL)
          AND (${anyScope} = 1
            OR (${match} = 1 AND (${project} IS NULL OR project = ${project}) AND (${thread} IS NULL OR thread = ${thread}))
            OR (${match} = 0 AND (thread = ${thread} OR (project = ${project} AND thread IS NULL))))
        ORDER BY updated_at DESC, rowid DESC`,
    )
    yield* Effect.annotateCurrentSpan({ 'whiteboard.boards': rows.length })

    return { boards: yield* Effect.forEach(rows, summaryOf) }
  }, asStorageFailure)

  const read = Effect.fn('whiteboard read')(function* (input: { readonly boardId: string }) {
    const row = yield* load(input.boardId)
    const summary = yield* summaryOf(row)
    const scene = row.copied_at === null ? yield* decodeScene(row.scene_json) : yield* options.sharedScene(summary)
    const board: Board = { board: summary, scene, texts: SceneModel.texts(scene.elements) }

    return board
  }, asStorageFailure)

  const invalidShape = (failure: { readonly _tag: 'UnknownEndpoint' | 'DuplicateId'; readonly id: string }) =>
    new BoardInputInvalid(
      failure._tag === 'UnknownEndpoint'
        ? {
            message: `no shape with id ${failure.id} is on the board or earlier in this call`,
            hint: 'give the target shape an `id` (or read the board for existing ids), or pass a point {x, y}',
          }
        : { message: `a shape with id ${failure.id} is already on the board`, hint: 'pick another id, or omit it to have one minted' },
    )

  const create = Effect.fn('whiteboard create')(function* (input: CreateInput) {
    const scope = (yield* CurrentInvocation).scope
    const project = input.project ?? scope.project ?? null
    const thread = input.thread ?? scope.thread ?? null
    const now = yield* Clock.currentTimeMillis
    const drawn = yield* SceneModel.draw({ existing: input.elements ?? [], shapes: input.shapes ?? [], now }).pipe(Effect.mapError(invalidShape))
    const scene: Scene = { elements: drawn.elements, appState: {}, files: {} }
    const id = WallClock.randomId()
    const elementCount = SceneModel.liveCount(scene.elements)
    yield* sql`INSERT INTO whiteboard_boards (id, project, thread, title, revision, scene_json, element_count, created_at, updated_at, deleted_at)
      VALUES (${id}, ${project}, ${thread}, ${input.title}, 1, ${yield* encodeBounded(scene)}, ${elementCount}, ${now}, ${now}, NULL)`
    yield* Effect.annotateCurrentSpan({ 'whiteboard.board': id, 'whiteboard.elements': scene.elements.length })
    return yield* summaryOf({
      id,
      project,
      thread,
      title: input.title,
      revision: 1,
      element_count: elementCount,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    })
  }, asStorageFailure)

  const update = Effect.fn('whiteboard update')(function* (input: UpdateInput) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* checkedForWrite(input.boardId, input.expectedRevision)
        return yield* replace({
          row: current.row,
          expectedRevision: input.expectedRevision,
          title: input.title ?? current.row.title,
          scene: {
            elements: input.elements ?? current.scene.elements,
            appState: input.appState ?? current.scene.appState,
            files: input.files ?? current.scene.files,
          },
          deletedAt: null,
        })
      }),
    )
  }, asStorageFailure)

  const draw = Effect.fn('whiteboard draw')(function* (input: DrawInput) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* checkedForWrite(input.boardId, input.expectedRevision)
        const drawn = yield* SceneModel.draw({ existing: current.scene.elements, shapes: input.shapes, now: yield* Clock.currentTimeMillis }).pipe(
          Effect.mapError(invalidShape),
        )
        const board = yield* replace({
          row: current.row,
          expectedRevision: current.row.revision,
          title: current.row.title,
          scene: { ...current.scene, elements: drawn.elements },
          deletedAt: null,
        })
        yield* Effect.annotateCurrentSpan({ 'whiteboard.board': board.id, 'whiteboard.shapes': drawn.ids.length })

        return { board, ids: drawn.ids }
      }),
    )
  }, asStorageFailure)

  /** Delete and restore only move a board in and out of Recently deleted; the scene is never touched. */
  const setDeleted = (operation: 'remove' | 'restore') =>
    Effect.fn(`whiteboard ${operation}`)(function* (input: { readonly boardId: string }) {
      const row = yield* load(input.boardId)
      if ((row.deleted_at !== null) === (operation === 'remove')) return yield* summaryOf(row)
      const now = yield* Clock.currentTimeMillis
      yield* sql`UPDATE whiteboard_boards SET deleted_at = ${operation === 'remove' ? now : null}, revision = revision + 1, updated_at = ${now}
        WHERE id = ${row.id}`
      return yield* summaryOf(yield* load(row.id))
    }, asStorageFailure)

  /** The board and, while it was not copied, the drawing its row holds. */
  const original = Effect.fn('whiteboard original')(function* (boardId: string) {
    const row = yield* load(boardId)
    const board: StoredBoard = { summary: yield* summaryOf(row), copied: row.copied_at !== null }

    return { ...board, scene: row.copied_at === null ? yield* decodeScene(row.scene_json) : undefined }
  }, asStorageFailure)

  /** Whether a board was copied, without its drawing; `undefined` when there is no such board. */
  const stored = Effect.fn('whiteboard stored')(function* (boardId: string) {
    const [row] = yield* decodeCopiedRows(
      yield* sql`SELECT id, project, thread, title, revision, element_count, created_at, updated_at, deleted_at, copied_at IS NOT NULL AS copied
        FROM whiteboard_boards WHERE id = ${boardId}`,
    )
    if (row === undefined) return undefined
    const board: StoredBoard = { summary: yield* summaryOf(row), copied: row.copied === 1 }

    return board
  }, asStorageFailure)

  /** Its drawing is in the shared panel now: the row keeps the original beside it, for this board alone. */
  const markCopied = Effect.fn('whiteboard copied')(function* (boardId: string) {
    const now = yield* Clock.currentTimeMillis
    yield* sql`UPDATE whiteboard_boards SET original_json = scene_json, scene_json = '', copied_at = ${now}, revision = revision + 1, updated_at = ${now}
      WHERE id = ${boardId} AND copied_at IS NULL`
    return yield* summaryOf(yield* load(boardId))
  }, asStorageFailure)

  return { list, read, create, update, draw, remove: setDeleted('remove'), restore: setDeleted('restore'), original, stored, markCopied }
})
