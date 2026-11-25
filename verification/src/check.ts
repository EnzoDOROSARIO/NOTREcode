import type { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'

/** Platform facts a check may require; the runner skips the check elsewhere instead of failing it. */
export const platforms = ['darwin', 'linux', 'win32'] as const
export type Platform = (typeof platforms)[number]

/**
 * What a check needs to run. Every missing requirement is a *skip with the reason*, never a failure: a laptop with no
 * Claude CLI has not broken the Claude turn, it simply cannot prove it. The reasons land in the report.
 */
export interface Requirement {
  /** Every one of these environment variables must be set (their names only are ever printed, never their values). */
  readonly env?: ReadonlyArray<string>
  /** Every one of these binaries must be on `PATH` or in this repository's `node_modules/.bin`. */
  readonly binaries?: ReadonlyArray<string>
  /** The check only makes sense on these platforms. */
  readonly platforms?: ReadonlyArray<Platform>
  /** Anything else the check needs that no probe can see (a second machine, a signed-in CLI…). */
  readonly note?: string
}

export type Status = 'passed' | 'failed' | 'skipped'

/** One line of the report. `evidence` keeps the command and the part of its output that proves it. */
export interface CheckResult {
  readonly status: Status
  readonly detail: string
  readonly evidence?: string
}

/**
 * How expensive a run is: `none` is free, `tokens` spends a model or a subscription, `money` bills a cloud account,
 * `machine` spawns long work.
 */
export type Cost = 'none' | 'tokens' | 'money' | 'machine'

/** The environment a check runs in: where the repository is, what the runner was started with. */
export interface CheckContext {
  readonly repoRoot: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly platform: Platform
}

/** Tests and checks open scopes (temp directories, child processes); the runner provides one scope per check. */
export type CheckServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope

/** A check: one unproven claim, its requirement, and the program that proves or disproves it. */
export interface Check {
  readonly id: string
  readonly title: string
  readonly cost: Cost
  readonly requires: Requirement
  /** The row of `plans/17-verification-debt.md` this check closes. */
  readonly ledger: string
  /** Minutes of wall time (a browser, a cold dev server): `--skip-slow` leaves it out of any selection. */
  readonly slow?: true
  readonly run: (context: CheckContext) => Effect.Effect<CheckResult, CheckFailure, CheckServices>
}

/** A check's own failure: what could not be proved, how to look into it, and the output that says so. */
export class CheckFailure extends Schema.TaggedError<CheckFailure>()('CheckFailure', {
  message: Schema.String,
  hint: Schema.optionalKey(Schema.String),
  evidence: Schema.optionalKey(Schema.String),
}) {}

/** The result helpers every check writes its verdict with, grouped so the module exports one value. */
export class Checks {
  static passed(detail: string, evidence?: string): CheckResult {
    return evidence === undefined ? { status: 'passed', detail } : { status: 'passed', detail, evidence }
  }

  static failed(failure: CheckFailure): CheckResult {
    const lines = [failure.message, ...(failure.hint === undefined ? [] : [`→ ${failure.hint}`])]
    return failure.evidence === undefined
      ? { status: 'failed', detail: lines.join(' ') }
      : { status: 'failed', detail: lines.join(' '), evidence: failure.evidence }
  }

  static skipped(detail: string): CheckResult {
    return { status: 'skipped', detail }
  }

  /** A one-line condition a check must hold; fails the check with the evidence when it does not. */
  static requireThat(condition: boolean, message: string, evidence?: string) {
    return condition ? Effect.void : Effect.fail(new CheckFailure(evidence === undefined ? { message } : { message, evidence }))
  }

  /** The last lines of an output pair: enough to name a failure without pasting a whole log into the report. */
  static tail(stdout: string, stderr: string, lines = 12): string {
    const picked = [stdout.trim(), stderr.trim()].filter(text => text !== '')
    return picked.flatMap(text => text.split('\n').slice(-lines)).join('\n')
  }

  /** The first lines of an output: the one-line proof a passing check keeps. */
  static quote(text: string, lines = 6): string {
    return text.trim().split('\n').slice(0, lines).join('\n')
  }
}
