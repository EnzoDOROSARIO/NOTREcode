export type SweepProcessKind = 'worker' | 'keeper' | 'lander' | 'tmux-server' | 'unknown'

export type SweepSessionStatus = 'alive' | 'dead' | 'unknown'

export interface ObservedProcess {
  readonly kind: SweepProcessKind
  readonly cwd: string
  readonly session: SweepSessionStatus
  readonly sessionName: string | null
}

export interface WorktreeIdentity {
  readonly path: string
  readonly workerSession: string
  readonly lastActivity: number | null
}

export type SweepKeepReason =
  | 'not-a-worker'
  | 'invalid-cwd'
  | 'outside-worktrees'
  | 'invalid-worktrees'
  | 'ambiguous-worktree'
  | 'session-unobserved'
  | 'session-mismatch'
  | 'liveness-unknown'
  | 'no-activity'
  | 'invalid-observation'
  | 'grace'

export type SweepIdentity =
  | { readonly verdict: 'eligible'; readonly worktree: string; readonly workerSession: string; readonly lastActivity: number }
  | { readonly verdict: 'keep'; readonly reason: SweepKeepReason; readonly worktree: string | null }

export const classifySweep = (input: {
  readonly process: ObservedProcess
  readonly worktrees: ReadonlyArray<WorktreeIdentity>
  readonly now: number
}): SweepIdentity => ({ verdict: 'keep', reason: 'not-a-worker', worktree: null })
