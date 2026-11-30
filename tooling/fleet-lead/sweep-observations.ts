import { decideSweep } from './sweep.ts'

/**
 * Which worktree a live process actually belongs to, decided from an observation instead of from a command line.
 *
 * `decideSweep` answers whether a session that is already known dead and already silent past grace may be swept. It takes
 * the owner name, the liveness and the last-activity stamp on trust. The live fleet's shell sweep filled those from `ps`
 * and a transcript grep, and both lied in three ways (2026-11-30, TRACKER 06:05):
 *
 * - A tmux server's argv still carries the worktree it was started from, so the server of a live worktree looked like
 *   that worktree's worker and was a sweep candidate the moment its transcript went quiet.
 * - A keeper has a recognisable name and no log at all, so the "silent past grace" rule had nothing to read and read the
 *   absence as silence.
 * - `job-1` matched `job-12` under a prefix test, so a worker belonging to a worktree the config never listed was
 *   attributed to `job-1` and could be swept on that worktree's silence.
 *
 * So identity is decided first and separately: the process must be a worker, its cwd must be the configured worktree or
 * below it on a path boundary, and its ancestry must name that worktree's one worker session. Everything else keeps, and
 * a keep states which evidence was missing or contradictory. `decideSweep` still makes the final call, unmodified, and
 * this module never signals, moves or deletes anything: it classifies what a host already observed.
 */

type SweepProcessKind = 'worker' | 'keeper' | 'lander' | 'tmux-server' | 'unknown'

/** Ancestry status of the worker session: whether the session that owns this process is still there. */
type SweepSessionStatus = 'alive' | 'dead' | 'unknown'

/** What a host already observed about one process. Nothing here is a command to run. */
export interface ObservedProcess {
  readonly kind: SweepProcessKind
  /** Absolute cwd as observed; a relative or empty reading is not evidence. */
  readonly cwd: string
  readonly session: SweepSessionStatus
  /** The worker session this process descends from, or null when the ancestry named none. */
  readonly sessionName: string | null
}

/** One configured worktree, plus the activity row read for it. `lastActivity: null` means there is no log at all. */
export interface WorktreeIdentity {
  readonly path: string
  /** The single worker session that runs this worktree's executor. */
  readonly workerSession: string
  /** Last activity in epoch milliseconds, or null when the log is missing. */
  readonly lastActivity: number | null
}

type SweepKeepReason =
  /** A tmux server, keeper or lander: infrastructure whose argv may still name a worktree it does not work in. */
  | 'not-a-worker'
  | 'invalid-cwd'
  | 'outside-worktrees'
  | 'invalid-worktrees'
  /** More than one configured worktree claims the cwd; the owner is then unknown, not the nearest match. */
  | 'ambiguous-worktree'
  | 'session-unobserved'
  | 'session-mismatch'
  | 'liveness-unknown'
  | 'no-activity'
  | 'invalid-observation'
  /** `decideSweep` refused: alive, inside grace, or a timestamp it cannot trust. */
  | 'grace'

export type SweepIdentity =
  | {
      readonly verdict: 'eligible'
      readonly worktree: string
      readonly workerSession: string
      readonly lastActivity: number
    }
  | {
      readonly verdict: 'keep'
      readonly reason: SweepKeepReason
      /** The configured worktree the observation resolved to, when it resolved to one at all. */
      readonly worktree: string | null
    }

const keep = (reason: SweepKeepReason, worktree: string | null = null): SweepIdentity => ({ verdict: 'keep', reason, worktree })

/** One spelling per path, so a configured trailing slash is not a second worktree. */
const normalize = (path: string): string => {
  const trimmed = path.replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

const isAbsolute = (path: string): boolean => path.startsWith('/') && !path.includes('\u0000')

/** Containment on a path boundary: `/srv/threads/job-1` holds `/srv/threads/job-1/apps`, never `/srv/threads/job-12`. */
const holds = (root: string, cwd: string): boolean => cwd === root || (root === '/' ? cwd.startsWith('/') : cwd.startsWith(`${root}/`))

/** A session name is one whitespace-free token: `job-1`, never `job-1 ` and never two names. */
const isName = (name: string): boolean => name.length > 0 && name === name.trim() && !/\s/.test(name)

const isStamp = (value: number | null): value is number => value !== null && Number.isFinite(value) && value >= 0

/**
 * Classify one observed process against the configured worktrees and their activity rows. Only an exact worker, in the
 * configured worktree or below it, under that worktree's session, dead, with a readable log past grace, is eligible.
 */
export const classifySweep = (input: {
  readonly process: ObservedProcess
  readonly worktrees: ReadonlyArray<WorktreeIdentity>
  readonly now: number
}): SweepIdentity => {
  // The observation is named for what it is, not `process`: a local binding of that name reads like the Node global and
  // trips the workspace guard that keeps `process` at the listed adapters.
  const { process: observed, worktrees, now } = input

  // A server, keeper or lander carries worktree-shaped argv without being that worktree's worker. Anything that is not a
  // named worker kind — including an observation that failed to classify — is not a sweep candidate.
  if (observed.kind !== 'worker') return keep('not-a-worker')

  if (!isAbsolute(observed.cwd)) return keep('invalid-cwd')
  const cwd = normalize(observed.cwd)

  // Validate every configured row first: a worktree missing its session, or with two rows for one path, cannot be
  // trusted to name an owner, and a wrong owner is the only way this classifier can do harm.
  const paths = new Set<string>()
  for (const row of worktrees) {
    if (!isAbsolute(row.path) || !isName(row.workerSession)) return keep('invalid-worktrees')
    const path = normalize(row.path)
    if (paths.has(path)) return keep('invalid-worktrees')
    paths.add(path)
  }

  const matches = worktrees.filter(row => holds(normalize(row.path), cwd))
  if (matches.length === 0) return keep('outside-worktrees')
  if (matches.length > 1) return keep('ambiguous-worktree')

  const [worktree] = matches
  if (worktree === undefined) return keep('outside-worktrees')
  const path = normalize(worktree.path)

  // Ancestry decides whose session this is. A process with no named session, or one naming a different worktree, is not
  // evidence that the configured worktree's worker is gone.
  if (observed.sessionName === null || !isName(observed.sessionName)) return keep('session-unobserved', path)
  if (observed.sessionName !== worktree.workerSession) return keep('session-mismatch', path)
  if (observed.session === 'unknown') return keep('liveness-unknown', path)
  if (worktree.lastActivity === null) return keep('no-activity', path)
  if (!isStamp(worktree.lastActivity) || !isStamp(now)) return keep('invalid-observation', path)

  // The grace, ownership and timestamp rules stay in `decideSweep`: one place decides a sweep, this one only proves the
  // process is the session that decision is about.
  const verdict = decideSweep({
    owner: worktree.workerSession,
    alive: observed.session === 'alive',
    now,
    lastActivity: worktree.lastActivity,
  })
  if (verdict === 'keep') return keep('grace', path)
  return { verdict: 'eligible', worktree: path, workerSession: worktree.workerSession, lastActivity: worktree.lastActivity }
}
