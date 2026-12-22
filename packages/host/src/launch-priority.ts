import { Effect, FileSystem, Path, Redacted, Schema } from 'effect'
import { ChildProcess } from 'effect/process'
import { Host } from './host.ts'

/**
 * The priority an agent's command tree runs at (orchestrator's decision, 2026-12-22; the owner may veto). The agent
 * programs themselves are nearly idle — twelve
 * of them measured 0.11 core and about 1 GB together — but the commands they start are not: a test run with headless
 * browsers, a scratch `notre serve`, a web build. Those inherit the niceness of the CLI that started them, so one number
 * here decides how much of the machine the owner's own apps get to keep.
 *
 * `nice` is the wrapper, not a supervisor: it calls `setpriority` and then `exec`s the program it was given, so the pid
 * notrecode holds is the program's own pid and no process lives in between (a keeper re-attaches to that pid, a stop
 * signals it). That is why this is not `taskpolicy -b`: macOS's background class throttles disk too, which turns a timed
 * test into a timeout (two outside reviewers, 2026-12-22, and the owner's rule that a slower test that hits its limit is
 * a failure).
 */

/** 0 means "the same as everything else", which nothing can tell from off, so the ladder a person sets starts at 1. */
const mostUrgent = 1
const leastUrgent = 19

/**
 * `null` is off; 1–19 is the niceness (`19` yields the most, `10` is the default). Read by `agent-runtimes` for the CLIs
 * it launches and by `processes` for the processes an agent's thread owns, so the two share this one Schema.
 */
const ProcessPriority = Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: mostUrgent, maximum: leastUrgent }))).annotate({
  description:
    'How much less urgent than your own apps the commands an agent starts run: the agent CLIs notrecode launches (and every command they start, which inherits it) run at this niceness, so a test, a build or a browser yields to your editor when both want a core. Off (null) leaves them at your apps’ priority; 1–19, where 19 yields the most. Default 10 on macOS and Linux, and no change at all on a platform without `nice`.',
  default: 10,
})

/** Which platforms have a `nice` to exec through. Elsewhere a launch runs as it always did. */
const platformsWithNice = new Set(['darwin', 'linux'])

interface PriorityInput {
  readonly priority: number | null | undefined
  readonly platform: string
}

/** The niceness a launch uses here, or null for off and for a platform where `nice` would not be `nice`. */
const effective = (input: PriorityInput): number | null =>
  platformsWithNice.has(input.platform) && input.priority !== null && input.priority !== undefined ? input.priority : null

/**
 * The setting as a launch reads it: unset means the default (10 on macOS and Linux), and `null` means the person turned
 * it off, which is a different thing from never having set it.
 */
const chosen = (priority: number | null | undefined): number | null => (priority === undefined ? 10 : priority)

/**
 * The program a niced launch was asked for is not there. `nice` is what the caller spawns then, and `nice` starts even
 * when the program after it does not: the child would exit 127 and a person would read "the CLI exited 127" instead of
 * "could not start". So a niced launch looks the program up first and fails here, and each caller turns this into the
 * message it already showed for a spawn that could not start (`process.ts`, the Codex app-server, the keeper).
 */
class LaunchMissing extends Schema.TaggedError<LaunchMissing>()('LaunchMissing', {
  program: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The directories a bare program name is looked for in: the child's own `PATH` when the launch replaces its environment,
 * the inherited one when it extends it. A program with a `/` in it is a path, and is checked as one.
 */
const searchPathOf = Effect.fn('launch priority search path')(function* (options: ChildProcess.CommandOptions) {
  const host = yield* Host
  const inherited = yield* host.env
  const named = options.env?.['PATH']
  const path = named === undefined ? undefined : Redacted.isRedacted(named) ? Redacted.value(named) : named
  // The child's own when the launch replaces its environment, the inherited one when it extends it.
  const searchPath = options.extendEnv === false ? path : (path ?? inherited['PATH'])

  return searchPath ?? ''
})

/** Whether `program` is a file this launch could exec, as given (a path) or on the `PATH` the child would see. */
const finds = Effect.fn('launch priority finds the program')(function* (input: { readonly program: string; readonly searchPath: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (input.program.includes('/')) return yield* fs.exists(input.program)
  for (const directory of input.searchPath.split(':')) {
    if (directory !== '' && (yield* fs.exists(path.join(directory, input.program)))) return true
  }

  return false
})

/** The word that runs `program` (with `args`) through `nice` at `priority`, and nothing else in front of it. */
const niced = (priority: number, program: string, args: ReadonlyArray<string>): readonly [string, ReadonlyArray<string>] => [
  'nice',
  ['-n', String(priority), program, ...args],
]

/** What to spawn: the program itself, or `nice` in front of it. `nice` execs, so the pid stays the program's. */
const launch = Effect.fn('launch priority command')(function* (input: {
  readonly priority: number | null | undefined
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly options: ChildProcess.CommandOptions
}) {
  const host = yield* Host
  const priority = effective({ priority: input.priority, platform: host.platform })
  if (priority === null) return ChildProcess.make(input.binary, [...input.args], input.options)
  // `nice` would start and then exit 127: the caller's own "could not start" never happens, and the person reads a
  // number instead of the next step. Look the program up first, so a niced launch fails where an unniced one does.
  if (!(yield* finds({ program: input.binary, searchPath: yield* searchPathOf(input.options) })))
    return yield* new LaunchMissing({
      program: input.binary,
      message: 'it is not installed, or not on this PATH',
      hint: `Install ${input.binary}, or add its folder to PATH.`,
    })
  const [command, args] = niced(priority, input.binary, input.args)

  return ChildProcess.make(command, [...args], input.options)
})

/**
 * The program and arguments that run a shell line whole: `/bin/sh -c <script>`, with `nice` in front of the shell so the
 * script's own pipes and `&&` keep their meaning and every process the script starts inherits the priority. For a caller
 * that cannot build a `ChildProcess.Command` (a terminal binding takes a file and its arguments).
 */
const shellCommand = (input: {
  readonly priority: number | null | undefined
  readonly platform: string
  readonly script: string
}): readonly [string, ReadonlyArray<string>] => {
  const priority = effective({ priority: input.priority, platform: input.platform })

  return priority === null ? ['/bin/sh', ['-c', input.script]] : niced(priority, '/bin/sh', ['-c', input.script])
}

/** A shell line as one command: `/bin/sh -c <script>`, through `nice` when this process is niced. */
const launchScript = Effect.fn('launch priority shell')(function* (input: {
  readonly priority: number | null | undefined
  readonly script: string
  readonly options: ChildProcess.CommandOptions
}) {
  const host = yield* Host
  const priority = effective({ priority: input.priority, platform: host.platform })
  // Off: the script as the runtime always ran it, with the shell option making it one line.
  if (priority === null) return ChildProcess.make(input.script, { ...input.options, shell: true })
  // On: `nice` in front of a shell the launch names itself, so the shell option cannot wrap it a second time.
  const [command, args] = niced(priority, '/bin/sh', ['-c', input.script])

  return ChildProcess.make(command, [...args], { ...input.options, shell: false })
})

export const LaunchPriority = {
  setting: ProcessPriority,
  /** The niceness a launch uses when nobody set one, on the two platforms that have a `nice`. */
  default: 10,
  chosen,
  effective,
  shellCommand,
  launch,
  launchScript,
} as const
