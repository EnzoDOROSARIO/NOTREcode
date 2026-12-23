/* oxlint-disable antislop/no-export-bag -- this module is the boot seam: one contract (`CliBoot`) and the three calls a test makes through it; they are named as the harness always named them, so no call site gains a `.runCliIn` hop. */
import { Effect, type Queue, type Scope, type Terminal } from 'effect'
import { beforeAll } from 'vitest'
import type { CliFailure } from '@notrecode/cli-plugin'
import { cliBoot } from './registry.ts'

/**
 * The CLI boot a plugin test drives: the same `runCli`/`runMain` the binary runs, in this process, on a temporary home.
 * The implementation stays in the CLI app (`apps/cli/test/cli-boot.ts`); this contract is what a plugin's `test/` holds
 * on to, so it can assert its CLI surface without a dependency on the app (G6) and without a cross-root path (G12).
 */

export interface CliRunOptions {
  readonly home: string
  readonly project: string
  readonly args: ReadonlyArray<string>
  /** Extra environment variables (e.g. `NOTRECODE_SCRIPTED_MODEL`). */
  readonly env?: Readonly<Record<string, string>>
  /** Text on stdin (`-p` prompts, `ops run … -`). */
  readonly stdin?: string
  /** Booting as an interactive terminal: `notre <prompt>` opens the REPL instead of refusing (the typo guard's path). */
  readonly terminal?: boolean
  /** Lines the REPL reads (a line-mode terminal); the input ends after the last one. */
  readonly lines?: ReadonlyArray<string>
  /** Keep the scripted terminal open after the last line (a REPL that stays up until the test stops it). */
  readonly keepOpen?: boolean
  /** A live stdin a test writes to: the command's `readLine` takes from it instead of the preset lines. */
  readonly input?: Queue.Queue<string, Terminal.QuitError> | undefined
  /** Compose only these built-in entry ids (`ProfileBuiltins`): a render baseline pins a fixed, minimal set. */
  readonly builtins?: ReadonlyArray<string>
  /** The terminal's width (80 when absent): what a command lays its rows out against. */
  readonly columns?: number | undefined
}

export interface CliResult {
  /** Everything the command wrote, stdout and stderr in order (tests provide the output service, not the process streams). */
  readonly output: string
  readonly stdout: string
  readonly stderr: string
  /** The rendered failure, when the command failed (parse errors included). */
  readonly failure: CliFailure | undefined
  readonly success: boolean
  /** What the process would exit with. */
  readonly exitCode: number
}

/** Like `CliResult`, but through `runMain`: the rendered error and the exit code the binary returns. */
export interface CliMainResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly output: string
}

/** A long-running command started in the caller's scope: signals to read and act in between, never timers. */
export interface CliStream {
  /** The next complete stdout line; waits for the command to print it. */
  readonly nextLine: Effect.Effect<string>
  /** Writes one line to the command's terminal, for a command that asks while it runs. */
  readonly send: (line: string) => Effect.Effect<void>
  /** Closes the command's terminal, like Ctrl-D: its next read gets EOF once the lines already written are consumed. */
  readonly closeInput: Effect.Effect<void>
  /** What the command wrote on stderr so far, for a test that drives a command still running. */
  readonly stderr: Effect.Effect<string>
  /** Waits for the command to return on its own, for a test that asserts what it printed only after it finished. */
  readonly done: Effect.Effect<void>
  /** Interrupts the command (what Ctrl-C does through `main`) and returns what it wrote on stderr. */
  readonly stop: Effect.Effect<{ readonly stderr: string }>
}

/** What a checkout's `apps/cli/test/cli-boot.ts` registers: the CLI's own boot, behind one contract. */
export interface CliBoot {
  readonly runCliIn: (options: CliRunOptions) => Effect.Effect<CliResult>
  readonly runMainIn: (options: CliRunOptions) => Effect.Effect<CliMainResult>
  readonly startCli: (options: CliRunOptions) => Effect.Effect<CliStream, never, Scope.Scope>
  /** One scripted turn on a throwaway home: loads what a start needs, and checks nothing. */
  readonly firstStart: Effect.Effect<void>
}

/** Drives the real CLI in-process: the same `runMain` the binary uses, with a temp home and a buffered output. */
export const runCliIn = (options: CliRunOptions): Effect.Effect<CliResult> => Effect.flatMap(cliBoot, boot => boot.runCliIn(options))

/** Like `runCliIn`, but through `runMain`: the rendered error (envelope or `error:`/`hint:`) and the exit code. */
export const runMainIn = (options: CliRunOptions): Effect.Effect<CliMainResult> => Effect.flatMap(cliBoot, boot => boot.runMainIn(options))

/** Starts a long-running command (a tail, a watch) in the background of the caller's scope. */
export const startCli = (options: CliRunOptions): Effect.Effect<CliStream, never, Scope.Scope> => Effect.flatMap(cliBoot, boot => boot.startCli(options))

/**
 * A worker's first CLI start loads the CLI and every built-in plugin. With a cold module cache on the Linux fleet host
 * that took 30 to 40 s, against 0.3 to 2 s for each start after it, so whichever case came first ran into its own limit.
 *
 * Test files share one module graph per worker, so this module runs once per worker, while its first importer is
 * collected: that file pays the start here, before its cases, and the files after it find everything loaded. The 120 s
 * limit is for this start alone, three times the slowest one seen; no case needs a longer limit for it.
 *
 * `scratch.ts` and the CLI's own `cli-boot.ts` import `registry.ts` instead: a test that only wants a scratch home starts
 * no CLI.
 */
beforeAll(() => Effect.runPromise(Effect.flatMap(cliBoot, boot => boot.firstStart)), 120_000)
