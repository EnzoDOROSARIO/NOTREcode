import type { TeamVisibilityLevel } from './contracts.ts'

/**
 * Who may see and do what with a thread, from the visibility rows of one team: a thread's own row wins over its project's
 * row, and a scope with no row is `private`. A level is a preset of member rights, and a share carries those rights: a
 * level change is a share change, never a hand-issued capability.
 */

/** One visibility row, in the shape the comparison needs: no team id, because the caller already filtered by team. */
export interface VisibilityRow {
  readonly scope: 'project' | 'thread'
  /** The local project path (`project`) or the local thread id (`thread`). */
  readonly key: string
  readonly level: TeamVisibilityLevel
}

/** The rights a level carries: the names `threads.share` takes, so a level is nothing more than a preset of them. */
export type ShareRight = 'read' | 'queue' | 'steer'

/** The visibility of a team's threads, as pure rules: the store holds the rows, this decides what they mean. */
export class Visibility {
  /**
   * The rights one level shares: `team` reads, `steerable` also queues and steers. No level ever carries `approve`:
   * approving a run stays the owner's, whatever a teammate's level is.
   */
  static readonly rights = (level: TeamVisibilityLevel): ReadonlyArray<ShareRight> => {
    switch (level) {
      case 'private':
        return []
      case 'team':
        return ['read']
      case 'steerable':
        return ['read', 'queue', 'steer']
    }
  }

  /**
   * The level a share's peer operations came from, so a reconcile compares what it wants with what it already signed
   * instead of re-issuing every capability on every pass. A share with no operation reads as `private`.
   */
  static readonly levelOf = (operations: ReadonlyArray<string>): TeamVisibilityLevel => {
    if (operations.includes('messages.send')) return 'steerable'
    return operations.includes('messages.list') ? 'team' : 'private'
  }

  /** True when a teammate may learn that the thread exists at all: every level but `private`. */
  static readonly visible = (level: TeamVisibilityLevel): level is 'team' | 'steerable' => level !== 'private'

  /** A thread's own row wins over the row of the project it belongs to; no row at either scope means `private`. */
  static readonly resolve = (options: {
    readonly thread: string
    readonly project: string | null
    readonly rows: ReadonlyArray<VisibilityRow>
  }): TeamVisibilityLevel => {
    const own = options.rows.find(row => row.scope === 'thread' && row.key === options.thread)
    if (own !== undefined) return own.level
    if (options.project === null) return 'private'
    const project = options.rows.find(row => row.scope === 'project' && row.key === options.project)
    return project?.level ?? 'private'
  }
}
