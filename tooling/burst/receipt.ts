import { Effect, FileSystem, Path, Schema } from 'effect'
import type { BurstRefusal } from './manifest.ts'

/**
 * The precheck is the executor's one cheap proof before its single commit: format and lint on the files it changed,
 * plus the tests the selection says that change must run. Typecheck and knip are deliberately pooled on the integrator's
 * fleet host, where one run covers the whole burst. The receipt is JSON so the child can return it and the integrator can
 * read what actually ran, instead of trusting prose.
 *
 * The commands are the repository's own: `lint:changed` (the oxlint ratchet read on one change) and `test:select` (the
 * test files the change must run, from Vitest's own record). This module names them once; nothing reimplements either.
 */

/** The three checks a receipt covers, in the order the precheck runs them. */
const PrecheckCheckId = Schema.Literals(['fmt', 'lint', 'tests'])
type PrecheckCheckId = typeof PrecheckCheckId.Type

/** One check's result: what ran, how it ended, and the tail of what it printed when it did not pass. */
export const PrecheckCheckResult = Schema.Struct({
  id: PrecheckCheckId,
  /** The command as a person would paste it. */
  command: Schema.String,
  status: Schema.Literals(['passed', 'failed', 'timed-out', 'skipped']),
  exitCode: Schema.Number,
  seconds: Schema.Number,
  /** Bounded to the last 2 000 characters of the combined output: a receipt a person reads, not a log dump. */
  outputTail: Schema.String,
})
export type PrecheckCheckResult = typeof PrecheckCheckResult.Type

/** The receipt: the commit it proves, the files it read, and the three checks it ran. */
export const PrecheckReceipt = Schema.Struct({
  version: Schema.Literal(1),
  /** The working copy's commit id at the time of the run (describe first, then precheck, then `jj new`). */
  sha: Schema.String,
  /** The revision the change was read against: `@-` for an executor's single commit. */
  base: Schema.String,
  /** The burst slice the executor is running, when it was started from one. */
  slice: Schema.NullOr(Schema.String),
  files: Schema.Array(Schema.String),
  checks: Schema.Array(PrecheckCheckResult),
  /** True only when every check passed or was skipped with a reason. */
  ok: Schema.Boolean,
})
export type PrecheckReceipt = typeof PrecheckReceipt.Type

/** One command the precheck runs, with its own budget: a stuck formatter must not eat the executor's turn. */
interface PrecheckCommand {
  readonly id: PrecheckCheckId
  readonly command: ReadonlyArray<string>
  readonly timeoutMs: number
}

/** The precheck's commands, or the refusal that stops it proving nothing. */
export interface PlannedPrecheck {
  readonly refusal: BurstRefusal | null
  readonly plan: PrecheckPlan
}

/** What the precheck will run, and the commit it proves. */
export interface PrecheckPlan {
  readonly sha: string
  readonly base: string
  readonly slice: string | null
  readonly files: ReadonlyArray<string>
  readonly checks: ReadonlyArray<PrecheckCommand>
}

/** The receipt's rules, its command plan and its one writer. */
export class Precheck {
  /** Where a receipt lives, inside the workspace it proves: untracked, one per commit id. */
  static readonly pathOf = (input: { readonly root: string; readonly sha: string }): string => `${input.root}/.notrecode/burst/receipts/${input.sha}.json`

  /**
   * The three commands for a change, or the refusal that stops a receipt proving nothing: no changed file, or a sha
   * that is not a commit id. The fmt command keeps every changed path (a deleted one included) and
   * `--no-error-on-unmatched-pattern`, so a path oxfmt cannot read is not an error: a receipt over a binary proves what
   * the other files prove.
   */
  static readonly planOf = (input: {
    readonly root: string
    readonly sha: string
    readonly base: string
    readonly slice: string | null
    readonly files: ReadonlyArray<string>
  }): PlannedPrecheck => {
    if (!/^[0-9a-f]{12,40}$/u.test(input.sha)) {
      return {
        refusal: {
          message: `the precheck sha ${JSON.stringify(input.sha)} is not a commit id`,
          hint: 'Describe the change first (`jj describe -m "<title>"`), then run the precheck: it records the working copy’s own commit id.',
        },
        plan: { sha: input.sha, base: input.base, slice: input.slice, files: input.files, checks: [] },
      }
    }
    if (input.files.length === 0) {
      return {
        refusal: {
          message: 'a receipt over no file proves nothing',
          hint: 'Change the files the slice owns first: an empty change lands nothing, and a receipt over it would say so as if it were green.',
        },
        plan: { sha: input.sha, base: input.base, slice: input.slice, files: input.files, checks: [] },
      }
    }
    const checks: ReadonlyArray<PrecheckCommand> = [
      {
        id: 'fmt',
        command: [`${input.root}/node_modules/.bin/oxfmt`, '--check', '--no-error-on-unmatched-pattern', ...input.files],
        timeoutMs: 120_000,
      },
      { id: 'lint', command: ['node', '--run', 'lint:changed'], timeoutMs: 300_000 },
      { id: 'tests', command: ['node', '--run', 'test:select', '--', '--base', input.base, '--run'], timeoutMs: 1_800_000 },
    ]
    return {
      refusal: null,
      plan: { sha: input.sha, base: input.base, slice: input.slice, files: input.files, checks },
    }
  }

  /** The receipt, with `ok` read from the results: a skipped check is green, a failed or timed-out one never is. */
  static readonly receiptOf = (input: { readonly plan: PrecheckPlan; readonly results: ReadonlyArray<PrecheckCheckResult> }): PrecheckReceipt => {
    const checks = input.plan.checks.map(entry => {
      const result = input.results.find(candidate => candidate.id === entry.id)
      if (result !== undefined) return result
      return {
        id: entry.id,
        command: entry.command.join(' '),
        status: 'skipped' as const,
        exitCode: 0,
        seconds: 0,
        outputTail: 'the check did not run',
      }
    })
    const ok = checks.every(check => check.status === 'passed' || check.status === 'skipped')
    return {
      version: 1,
      sha: input.plan.sha,
      base: input.plan.base,
      slice: input.plan.slice,
      files: [...input.plan.files],
      checks,
      ok,
    }
  }

  /** Why a receipt cannot be returned as proof, or null: an honest green one over the commit it read. */
  static readonly refusalOf = (input: { readonly receipt: PrecheckReceipt; readonly finalSha?: string | undefined }): BurstRefusal | null => {
    const receipt = input.receipt
    if (!/^[0-9a-f]{12,40}$/u.test(receipt.sha)) {
      return {
        message: `the receipt sha ${JSON.stringify(receipt.sha)} is not a commit id`,
        hint: 'Write the working copy’s commit id (`jj log -r @ -T commit_id`), not the change id or a branch name.',
      }
    }
    const failed = receipt.checks.filter(check => check.status === 'failed' || check.status === 'timed-out')
    if (receipt.ok && failed.length > 0) {
      return {
        message: `the receipt says ok: true while ${failed.map(check => check.id).join(', ')} did not pass`,
        hint: 'Let the precheck compute `ok`: a hand-edited receipt is not proof, and the integrator reruns what it cannot believe.',
      }
    }
    if (!receipt.ok) {
      return {
        message: `the precheck did not pass${failed.length === 0 ? '' : `: ${failed.map(check => check.id).join(', ')}`}`,
        hint: 'Fix what the failing check printed, then run the precheck again: a red receipt is what the integrator would have caught at landing.',
      }
    }
    if (receipt.files.length === 0) {
      return {
        message: 'a receipt over no file proves nothing',
        hint: 'Run the precheck on the change it is about: a zero-file receipt cannot gate a commit.',
      }
    }
    if (input.finalSha !== undefined && input.finalSha !== receipt.sha) {
      return {
        message: `the working copy moved during the precheck (${receipt.sha} → ${input.finalSha}): the receipt proves the old tree`,
        hint: 'Run the precheck after the last edit, then `jj new` to keep the commit id it recorded.',
      }
    }
    return null
  }

  /** Writes the receipt under the workspace's `.notrecode/burst/receipts/<sha>.json` and answers the path. */
  static readonly write = (input: { readonly root: string; readonly receipt: PrecheckReceipt }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.join(input.root, '.notrecode', 'burst', 'receipts', `${input.receipt.sha}.json`)
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, `${JSON.stringify(input.receipt, null, 2)}\n`)

      return file
    })
}
