import type { ToolFailureGroup, ToolFailureKind } from './contracts.ts'

/**
 * When the same step fails the same way over and over, the journal has one row per failure and the inspector reads like
 * a stuck loop: an agent turn that retried a denied shell six times filled six identical lines. This groups them.
 *
 * Three kinds are kept apart on purpose, because they need three different fixes and used to hide behind one message: a
 * non-zero exit code (the command ran and refused the work), a failure that recorded nothing at all (missing telemetry,
 * so no exit code and no message to act on) and a refusal (a permission or a guard, before the command ran).
 */

/** One journaled activity event, as this reading needs it. */
export interface FailureRow {
  readonly seq: number
  readonly at: number
  readonly name: string
  readonly status: string
  readonly error: string | null
}

/** A group and the journal rows it holds, so the timeline can leave them out of its one-line-per-step view. */
export interface FailureGroup extends ToolFailureGroup {
  readonly seqs: ReadonlyArray<number>
}

/**
 * An agent turn journals each call as `step:<n>:tool:<i>:<activity>`, and an approved call as `<name>:approved`: neither
 * the step nor the call's position in it is the activity that failed. A journal written before the activity's name was
 * recorded stops at the index (`step:<n>:tool:<i>`), and then the index is all there is to name the group by.
 */
const stepPrefix = /^step:\d+:/
const callPrefix = /^tool:\d+:/
const approvalSuffix = /:approved$/

/** `exited with code 2`, `exit code 2`, `exit status 2`, `exit 2`. */
const exitPattern = /\bexit(?:ed)?(?: with)?(?: status| code)?\s+(\d+)/i
/** A refusal: the OS's, or a guard's own wording. `denied` alone covers "permission denied" and "access denied". */
const denialPattern = /\b(?:permission denied|operation not permitted|access denied|denied|EACCES|EPERM|read-only|refused|not allowed)\b/i

/** A message long enough to tell two failures apart, short enough for one inspector line. */
const cut = 200

/** The activity a failure belongs to, with the step an agent turn wrapped it in and its approval marker stripped. */
const toolOf = (name: string): string => name.replace(stepPrefix, '').replace(callPrefix, '').replace(approvalSuffix, '')

const normalize = (error: string): string | null => {
  const line = (error.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim()
  return line === '' ? null : line.length > cut ? `${line.slice(0, cut)}…` : line
}

/** The status a message reports, whether or not the message also says it was refused. */
const exitCodeOf = (reason: string): number | null => {
  const found = exitPattern.exec(reason)
  return found === null ? null : Number(found[1])
}

const kindOf = (reason: string | null, exitCode: number | null): ToolFailureKind => {
  if (reason === null) return 'missing-telemetry'
  // A denial is the cause and wins over the status the shell wrapped it in; anything else that named a status is that.
  if (denialPattern.test(reason)) return 'permission-denied'
  if (exitCode !== null) return 'exit-code'
  return 'reported'
}

/**
 * The failures of one run, oldest first, each run of consecutive ones of the same activity for the same reason collapsed
 * into a group with a count. A different reason, a different kind or another activity's failure in between starts a new
 * group, so a count always means "it failed exactly this way, again". A group also names the `started` row of each
 * attempt it counts, so the timeline can leave those attempts out of its one-line-per-step view.
 */
export const summarizeFailures = (rows: ReadonlyArray<FailureRow>): ReadonlyArray<FailureGroup> => {
  const groups: Array<{ group: FailureGroup; seqs: Array<number> }> = []
  const attemptOf = (index: number): ReadonlyArray<number> => {
    const before = rows[index - 1]
    const row = rows[index]
    if (before === undefined || row === undefined || before.name !== row.name || before.status !== 'started') return []
    return [before.seq]
  }
  for (const [index, row] of rows.entries()) {
    if (row.status !== 'failed') continue
    const reason = row.error === null ? null : normalize(row.error)
    const exitCode = reason === null ? null : exitCodeOf(reason)
    const group: FailureGroup = {
      kind: kindOf(reason, exitCode),
      tool: toolOf(row.name),
      exitCode,
      reason,
      count: 1,
      firstAt: row.at,
      lastAt: row.at,
      seqs: [...attemptOf(index), row.seq],
    }
    const open = groups.at(-1)
    if (
      open !== undefined &&
      open.group.kind === group.kind &&
      open.group.tool === group.tool &&
      open.group.exitCode === group.exitCode &&
      open.group.reason === group.reason
    ) {
      groups[groups.length - 1] = { group: { ...open.group, count: open.group.count + 1, lastAt: row.at }, seqs: [...open.seqs, ...group.seqs] }
      continue
    }
    groups.push({ group, seqs: [...group.seqs] })
  }
  return groups.map(({ group, seqs }) => ({ ...group, seqs }))
}

/** What one repeated failure says on its line: the message itself, and a plain sentence when it recorded none. */
export const describeFailure = (group: ToolFailureGroup): string | null =>
  group.kind === 'missing-telemetry' ? 'no telemetry: the failure recorded no reason' : group.reason
