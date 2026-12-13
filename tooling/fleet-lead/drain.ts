import { Effect, FileSystem, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { bisectLanding } from './landing.ts'
import { acquireLock } from './lock.ts'
import { FleetQueue } from './queue.ts'

/**
 * `drain` is the landing queue's one verb: take the lock, read the queue file, stack up to `batch` members, land that
 * stack once, bisect a red stack member by member, print one verdict per member, then re-read the queue and rewrite it
 * with what did not land, so a line queued during the landing survives.
 *
 * It replaces the lead thread's `/tmp/land-queue.sh`. That script stacked lines itself, ran one land per line, bisected
 * by re-running `land-git.sh` on sub-stacks under a `RERUN_TIMEOUT`, and rewrote the queue in place, so a crash between
 * the push and the rewrite either dropped a land or repeated it. Here every step is a returned value: the lock makes
 * one drain per queue possible (`lock.ts`), the bisection is the tested `bisectLanding`, and the rewrite is derived
 * from the verdicts instead of from the script's own bookkeeping.
 *
 * The land command is a caller-supplied argv (default `node --run land`, wired in `main.ts`): it receives the stack's
 * workspace names, and exit 0 means every member of that stack is on main. Exit codes are read, never greped — they are
 * the classes `tooling/land` already publishes: 2 conflicts, 8 usage (a workspace this repository does not have), and
 * 1/3/4/5/6/7 a step that refused the stack.
 */

type Command = readonly [string, ...string[]]

type DrainVerdict = 'pushed' | 'not_pushed' | 'conflicts' | 'no_workspace'

interface DrainMember {
  readonly workspace: string
  readonly verdict: DrainVerdict
  /** The pushed tip for `pushed`, the refusing step for `not_pushed`, the conflicting change ids for `conflicts`. */
  readonly detail: string
}

interface DrainResult {
  /** The members this run would land, in queue order; empty on a real run, filled by `--dry-run`. */
  readonly planned: ReadonlyArray<string>
  /** One verdict per attempted member, in queue order. */
  readonly members: ReadonlyArray<DrainMember>
  /** Every queued workspace that is still not on main, in queue order: what the queue keeps. */
  readonly remaining: ReadonlyArray<string>
  /** Whether the queue file was rewritten on disk. */
  readonly written: boolean
}

interface DrainOptions {
  /** The queue file: `<workspace> [test paths…]` per line, comments allowed. */
  readonly queue: string
  /** The drain lock directory; one drain at a time per queue. */
  readonly lock: string
  /** Where the land and its inspection commands run: the checkout that holds the members' workspaces. */
  readonly cwd: string
  /** How many queue lines one run may stack. */
  readonly batch: number
  readonly dryRun: boolean
  /** Lands one stack: argv gets the stack's workspace names appended, exit 0 means all of them are on main. */
  readonly land: Command
  /** Prints the tip the land pushed. */
  readonly head: Command
  /** Prints the conflicting change ids, asked only when a member reports conflicts. */
  readonly conflicts: Command | undefined
  readonly pid: number
  readonly token: string
  /** The liveness probe for a lock holder; `lock.ts`'s `pidIsAlive` asks `ps`, a test answers. */
  readonly isAlive: (pid: number) => Effect.Effect<boolean, never, ChildProcessSpawner.ChildProcessSpawner>
}

export class DrainRefused extends Schema.TaggedError<DrainRefused>()('DrainRefused', {
  message: Schema.String,
  hint: Schema.String,
  code: Schema.Number,
}) {}

/** `tooling/land`'s published exit classes, in the words a lead triages with. */
const namedStep = (code: number) => ({ 1: 'no-tip', 3: 'description', 4: 'rebase', 5: 'push', 6: 'gates', 7: 'jj' })[code] ?? `exit ${code}`

/**
 * A red stack member is classified by the exit code of the land that refused it alone: 2 names the conflicting change
 * ids, 8 means this repository has no such workspace, and every other step keeps its own name so the fix brief says
 * which one to reopen.
 */
const classify = (code: number): DrainVerdict => (code === 2 ? 'conflicts' : code === 8 ? 'no_workspace' : 'not_pushed')

const labels: Record<DrainVerdict, string> = {
  pushed: 'PUSHED',
  not_pushed: 'NOT_PUSHED',
  conflicts: 'CONFLICTS',
  no_workspace: 'NO_WORKSPACE',
}

/** One line per member, the shape a lead pastes into a status message. */
export const renderVerdict = (member: DrainMember) => {
  const line = `${labels[member.verdict]} ${member.workspace}`
  return member.detail === '' ? line : `${line} ${member.detail}`
}

/**
 * The rewritten queue keeps every comment and blank line, and drops exactly the lines whose workspace landed. Deriving
 * it from the original text (instead of re-rendering the parsed entries) keeps a queue file the owner annotates
 * annotated after a drain.
 */
const withoutLanded = (text: string, landed: ReadonlySet<string>) =>
  text
    .split('\n')
    .filter(raw => {
      const line = raw.trim()
      if (line === '' || line.trimStart().startsWith('#')) return true
      const [workspace = ''] = line.split(/\s+/)
      return !landed.has(workspace)
    })
    .join('\n')

const readOptional = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file).pipe(Effect.catch(() => Effect.succeed('')))
  })

const capture = (command: Command, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const output = yield* spawner.string(ChildProcess.make(command[0], command.slice(1), { cwd, stdin: 'ignore' }))

    return output.trim()
  })

const run = (command: Command, extra: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    return Number(yield* spawner.exitCode(ChildProcess.make(command[0], [...command.slice(1), ...extra], { cwd, stdin: 'ignore' })))
  })

/**
 * The stack's verdicts, then the queue rewritten with whatever did not land. The text is read again here, after the land
 * returned: a `fleet queue add` during those minutes is a line this run must keep, so the rewrite is derived from the
 * file as it is now, never from the copy the stack was planned with.
 */
const landStack = (options: DrainOptions, planned: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    // The exit code of the land that refused a member alone; the bisection keeps no such record, so the attempt does.
    const codes = new Map<string, number>()
    const key = (members: ReadonlyArray<string>) => members.join('\n')
    const attempted = yield* bisectLanding({
      members: planned,
      attempt: (members: ReadonlyArray<string>) =>
        run(options.land, members, options.cwd).pipe(
          Effect.map(code => {
            codes.set(key(members), code)
            return code === 0 ? ('pushed' as const) : ('failed' as const)
          }),
        ),
    })

    const tip = attempted.some(entry => entry.verdict === 'pushed') ? yield* capture(options.head, options.cwd) : ''
    const members: Array<DrainMember> = []
    for (const entry of attempted) {
      if (entry.verdict === 'pushed') {
        members.push({ workspace: entry.member, verdict: 'pushed', detail: tip })
        continue
      }
      const code = codes.get(key([entry.member])) ?? 0
      const verdict = classify(code)
      let detail = namedStep(code)
      if (verdict === 'conflicts') detail = options.conflicts === undefined ? 'conflicts()' : yield* capture(options.conflicts, options.cwd)
      if (verdict === 'no_workspace') detail = ''
      members.push({ workspace: entry.member, verdict, detail })
    }

    const landed = new Set(members.filter(member => member.verdict === 'pushed').map(member => member.workspace))
    // Re-read, not the planned copy: lines queued while this stack landed survive the rewrite.
    const fresh = yield* readOptional(options.queue)
    const remaining = FleetQueue.parse(fresh)
      .entries.map(entry => entry.workspace)
      .filter(workspace => !landed.has(workspace))
    const next = withoutLanded(fresh, landed)
    if (next === fresh) return { planned: [], members, remaining, written: false } satisfies DrainResult
    yield* fs.writeFileString(options.queue, next).pipe(
      Effect.catchTag('PlatformError', cause =>
        Effect.fail(
          new DrainRefused({
            message: `Could not rewrite the queue at ${options.queue}: ${cause.message}`,
            hint: 'Check the path and its permissions; the verdicts above are still true.',
            code: 4,
          }),
        ),
      ),
    )

    return { planned: [], members, remaining, written: true } satisfies DrainResult
  })

const queueProblems = (options: DrainOptions, problems: ReadonlyArray<{ line: number; reason: string }>) => {
  const detail = problems.map(problem => `line ${problem.line}: ${problem.reason}`).join('; ')
  return new DrainRefused({
    message: `The queue at ${options.queue} has ${problems.length} problem(s): ${detail}`,
    hint: 'Fix or remove those lines: each workspace may appear once, as one safe token.',
    code: 4,
  })
}

/**
 * The mutating path: read the queue once the lock is held (a drain that reads first plans a stack against a file another
 * drain may still be rewriting), land it, and let `landStack` re-read for the rewrite.
 */
const drainLocked = (options: DrainOptions) =>
  Effect.gen(function* () {
    const text = yield* readOptional(options.queue)
    const { entries, problems } = FleetQueue.parse(text)
    if (problems.length > 0) return yield* queueProblems(options, problems)
    const stack = entries.slice(0, options.batch)
    const queued = entries.map(entry => entry.workspace)
    if (stack.length === 0) return { planned: [], members: [], remaining: queued, written: false } satisfies DrainResult
    return yield* landStack(
      options,
      stack.map(entry => entry.workspace),
    )
  })

export const drain = (options: DrainOptions) =>
  Effect.gen(function* () {
    if (!Number.isSafeInteger(options.batch) || options.batch < 1) {
      return yield* new DrainRefused({
        message: `--batch must be a positive whole number, got ${options.batch}.`,
        hint: 'For example: node --run fleet -- drain --batch 6',
        code: 2,
      })
    }
    // `--dry-run` answers what the stack would be and touches nothing: no lock, no land, no head, no queue write.
    if (options.dryRun) {
      const text = yield* readOptional(options.queue)
      const { entries, problems } = FleetQueue.parse(text)
      if (problems.length > 0) return yield* queueProblems(options, problems)
      const empty: DrainResult = { planned: [], members: [], remaining: entries.map(entry => entry.workspace), written: false }
      return { ...empty, planned: entries.slice(0, options.batch).map(entry => entry.workspace) } satisfies DrainResult
    }

    const lock = yield* acquireLock({ lock: options.lock, pid: options.pid, token: options.token, isAlive: options.isAlive })
    if (lock === null) {
      return yield* new DrainRefused({
        message: `Another drain holds ${options.lock}.`,
        hint: 'Wait for the running drain to finish, or remove the lock only after verifying the pid it names is gone.',
        code: 4,
      })
    }
    // `onExit`, not `ensuring`: a release that cannot remove its own lock has to surface, not be swallowed.
    return yield* drainLocked(options).pipe(Effect.onExit(() => lock.release))
  })
