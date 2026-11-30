import { Effect } from 'effect'
import type { CacheContext } from './cache.ts'
import type { Task } from './tasks.ts'

export interface AuditRow {
  readonly task: string
  readonly key: string
}

export interface AuditOutcome {
  readonly checked: number
  readonly skipped: number
  readonly rows: ReadonlyArray<AuditRow>
}

export const audit = (_input: {
  readonly context: CacheContext
  readonly tasks: ReadonlyArray<Task>
  readonly since: string | undefined
  readonly drop: boolean
}) => Effect.succeed({ checked: 0, skipped: 0, rows: [] as ReadonlyArray<AuditRow> } satisfies AuditOutcome)

export const exitCodeOf = (_outcome: AuditOutcome) => 0
