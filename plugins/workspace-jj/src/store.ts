import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Workspace, WorkspaceExists, WorkspaceNotFound, WorkspaceStorageFailure } from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-jj-workspaces',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE jj_workspaces (
            thread_id TEXT PRIMARY KEY,
            project TEXT NOT NULL,
            name TEXT NOT NULL,
            path TEXT NOT NULL UNIQUE,
            base TEXT NOT NULL,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX jj_workspaces_by_project ON jj_workspaces (project)`,
        ]),
      ),
    ),
  },
]

const WorkspaceRow = Schema.Struct({
  thread_id: Schema.String,
  project: Schema.String,
  name: Schema.String,
  path: Schema.String,
  base: Schema.String,
  created_at: Schema.Number,
})

const decodeWorkspaces = Schema.decodeUnknownEffect(Schema.Array(WorkspaceRow))

const toWorkspace = (row: typeof WorkspaceRow.Type): Workspace => ({
  thread: row.thread_id,
  project: row.project,
  name: row.name,
  path: row.path,
  base: row.base,
  createdAt: row.created_at,
})

const storageFailure = (cause: { readonly message: string }) =>
  new WorkspaceStorageFailure({
    message: `workspace storage failed: ${cause.message}`,
    hint: 'Check that the database file is writable and not held by another process, then retry.',
  })

const failStorage = (cause: { readonly message: string }) => Effect.fail(storageFailure(cause))

const notFound = (thread: string) =>
  new WorkspaceNotFound({ thread, hint: 'Create one with `workspaces.create`, or check the thread id with `workspaces.list`.' })

/** SQL for the workspace records. Errors are the contract's: storage and row-shape failures become `WorkspaceStorageFailure`. */
export const makeStore = (sql: SqlClient.SqlClient) => {
  const fields = sql.literal('thread_id, project, name, path, base, created_at')

  const workspaces = (query: Effect.Effect<ReadonlyArray<unknown>, { readonly message: string }>) =>
    query.pipe(
      Effect.flatMap(decodeWorkspaces),
      Effect.mapError(storageFailure),
      Effect.map(rows => rows.map(toWorkspace)),
    )

  const find = (thread: string) =>
    workspaces(sql`SELECT ${fields} FROM jj_workspaces WHERE thread_id = ${thread}`).pipe(Effect.map(rows => Option.fromIterable(rows)))

  return {
    /**
     * Records a workspace. The thread and the directory are unique: a second create for the same thread, or the same
     * directory for another thread, is a `WorkspaceExists` rather than an overwrite.
     */
    insert: (workspace: Workspace) =>
      workspaces(
        sql`INSERT INTO jj_workspaces (thread_id, project, name, path, base, created_at)
          VALUES (${workspace.thread}, ${workspace.project}, ${workspace.name}, ${workspace.path}, ${workspace.base}, ${workspace.createdAt})
          ON CONFLICT DO NOTHING
          RETURNING ${fields}`,
      ).pipe(
        Effect.flatMap(rows => {
          const [stored] = rows
          return stored === undefined
            ? Effect.fail(
                new WorkspaceExists({
                  thread: workspace.thread,
                  path: workspace.path,
                  hint: 'A workspace for this thread, or one at this directory, is already recorded. `workspaces.get` / `workspaces.list` show it; `workspaces.remove` frees the thread.',
                }),
              )
            : Effect.succeed(stored)
        }),
      ),

    find,

    get: (thread: string) => Effect.flatMap(find(thread), Option.match({ onNone: () => Effect.fail(notFound(thread)), onSome: Effect.succeed })),

    list: (project: string | undefined) =>
      workspaces(
        project === undefined
          ? sql`SELECT ${fields} FROM jj_workspaces ORDER BY created_at ASC, rowid ASC`
          : sql`SELECT ${fields} FROM jj_workspaces WHERE project = ${project} ORDER BY created_at ASC, rowid ASC`,
      ),

    remove: (thread: string) => sql`DELETE FROM jj_workspaces WHERE thread_id = ${thread}`.pipe(Effect.catchTag('SqlError', failStorage), Effect.asVoid),
  }
}

export type WorkspaceStore = ReturnType<typeof makeStore>
