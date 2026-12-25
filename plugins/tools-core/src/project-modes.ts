import { migrate, type Migration } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ProjectModes } from './approvals.ts'
import { ApprovalMode } from './contracts.ts'
import { ModeNotSaved } from './mode-not-saved.ts'

/**
 * The mode a person gave a project, kept in the installation's own database: the project's settings file travels with
 * the repository, and a mode chosen here is this person's, not everybody's.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-project-approval-modes',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE TABLE IF NOT EXISTS project_approval_modes (project TEXT PRIMARY KEY, mode TEXT NOT NULL)`),
    ),
  },
]

const Rows = Schema.Array(Schema.Struct({ project: Schema.String, mode: ApprovalMode }))

export const makeProjectModes = Effect.fn('project approval modes')(function* (sql: SqlClient.SqlClient) {
  yield* migrate({ plugin: 'approvals-project-modes', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql))

  return {
    // Modes that cannot be read stop the call that asked: answering "none" would let it run unasked.
    // whole-table-read: one row per project a person gave a mode, and the reader keeps them all.
    all: sql`SELECT project, mode FROM project_approval_modes`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Rows)),
      Effect.map(rows => new Map(rows.map(row => [row.project, row.mode]))),
      Effect.orDie,
    ),
    save: (project, mode) =>
      (mode === null
        ? sql`DELETE FROM project_approval_modes WHERE project = ${project}`
        : sql`INSERT INTO project_approval_modes (project, mode) VALUES (${project}, ${mode}) ON CONFLICT (project) DO UPDATE SET mode = excluded.mode`
      ).pipe(Effect.asVoid, Effect.mapError(ModeNotSaved.from)),
  } satisfies ProjectModes
})
