import type { TeamVisibilityLevel } from './contracts.ts'

/**
 * Who may see and do what with a thread, from the visibility rows of one team: a thread's own row wins over its project's
 * row, and a scope with no row is `private`. The level also names the peer operations a grant carries, so a level change
 * is a grant change, never a hand-issued capability.
 */

/** One visibility row, in the shape the comparison needs: no team id, because the caller already filtered by team. */
export interface VisibilityRow {
  readonly scope: 'project' | 'thread'
  /** The local project path (`project`) or the local thread id (`thread`). */
  readonly key: string
  readonly level: TeamVisibilityLevel
}

/** The visibility of a team's threads, as pure rules: the store holds the rows, this decides what they mean. */
export class Visibility {
  /**
   * The peer operations one level grants: `team` reads and comments, `steerable` also sends (which is what
   * `peers.thread.act` rides on, so steering goes through directly). No level ever grants `peers.thread.approve`:
   * approving a run stays the owner's, whatever a teammate's level is.
   */
  static readonly operations = (level: TeamVisibilityLevel): ReadonlyArray<string> => {
    switch (level) {
      case 'private':
        return []
      case 'team':
        return ['messages.list', 'messages.watch', 'team.comment', 'team.comments']
      case 'steerable':
        return ['messages.list', 'messages.watch', 'team.comment', 'team.comments', 'messages.send']
    }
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
