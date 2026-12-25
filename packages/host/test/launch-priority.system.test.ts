import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { niceOfShell } from './fixtures/nice-of-shell.ts'
import { LaunchPriority, ProcessStanding } from '../src/index.ts'
import { nodeHost } from '../src/node.ts'

/**
 * The claim that cannot be checked from argv alone: the priority a child *and* its grandchild report, and the pid the
 * server holds staying the program's own. `nice` execs the program it was given, so a stop, a signal or a keeper
 * re-attach that follows `handle.pid` still reaches the same command tree; a wrapper that stayed alive would be one more
 * process per agent, and the pid would be the wrapper's.
 *
 * A real child process, because the niceness a kernel keeps for a process is what this is about: nothing in-process can
 * report it.
 */

/** Prints the shell's pid and its niceness, then a grandchild's: both inherit what the launch set. */
const probe = [`echo "self $$ $(${niceOfShell})"`, `sh -c 'echo "grandchild $$ $(${niceOfShell})"'`].join('\n')

interface Reported {
  readonly whose: string
  readonly pid: number
  readonly nice: number
}

const reported = (lines: ReadonlyArray<string>): ReadonlyArray<Reported> =>
  lines.flatMap(line => {
    // `ps` pads its columns (BSD prints a signed number, GNU leading spaces): split on any run of whitespace.
    const [whose, pid, nice] = line.trim().split(/\s+/u)
    if (whose === undefined || pid === undefined || nice === undefined) return []
    const parsedPid = Number(pid)
    const parsedNice = Number(nice)
    return Number.isInteger(parsedPid) && Number.isInteger(parsedNice) ? [{ whose, pid: parsedPid, nice: parsedNice }] : []
  })

const ranAt = (input: { readonly priority: number | null }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      yield* LaunchPriority.launchScript({ priority: input.priority, script: probe, options: { stdin: 'ignore', stdout: 'pipe' } }),
    )
    const lines = yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runCollect,
      Effect.map(chunk => [...chunk]),
    )
    const exitCode = yield* handle.exitCode

    return { pid: Number(handle.pid), exitCode: Number(exitCode), lines }
  })

/** A spawn, a shell, `ps` twice and an exit: longer than the unit budget on a loaded machine, and never a wait. */
const probeBudget = 20_000

describe('an agent\u2019s command tree runs at the setting', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the child and its grandchild both report the priority, under the pid the launch returned',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const ran = yield* ranAt({ priority: 10 })
            assert.strictEqual(ran.exitCode, 0, `the probe exited ${ran.exitCode}: ${ran.lines.join(' | ')}`)
            const seen = reported(ran.lines)
            assert.strictEqual(seen.length, 2, `the probe reported ${seen.length} processes: ${ran.lines.join(' | ')}`)
            const self = seen.find(each => each.whose === 'self')
            const grandchild = seen.find(each => each.whose === 'grandchild')
            assert.isDefined(self, 'the probe did not report its own niceness')
            assert.isDefined(grandchild, 'the probe did not report its grandchild\u2019s niceness')
            // The pid the server signals and a keeper re-attaches to is the program's own, not a wrapper that stayed alive.
            assert.strictEqual(self?.pid, ran.pid, 'nice must exec the program, so the pid stays the same')
            const expected = Math.max(10, (yield* nodeHost.niceness(nodeHost.pid)) ?? 0)
            assert.strictEqual(self?.nice, expected)
            assert.strictEqual(grandchild?.nice, expected)
          }),
        ),
      probeBudget,
    )

    it.effect(
      'the setting off leaves the child and its grandchild where they were',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const ran = yield* ranAt({ priority: null })
            const own = (yield* nodeHost.niceness(nodeHost.pid)) ?? 0
            assert.strictEqual(ran.exitCode, 0, `the probe exited ${ran.exitCode}: ${ran.lines.join(' | ')}`)
            const seen = reported(ran.lines)
            assert.strictEqual(seen.length, 2, `the probe reported ${seen.length} processes: ${ran.lines.join(' | ')}`)
            assert.deepStrictEqual(
              seen.map(each => each.nice),
              Array.from({ length: 2 }, () => own),
            )
          }),
        ),
      probeBudget,
    )

    it.effect(
      'a launcher that runs lowered itself starts its agent at the setting, not at the sum',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const launcher = yield* spawner.spawn(
              ChildProcess.make('nice', ['-n', '5', process.execPath, new URL('fixtures/lowered-launcher.ts', import.meta.url).pathname], {
                stdin: 'ignore',
                stdout: 'pipe',
              }),
            )
            const printed = yield* launcher.stdout.pipe(Stream.decodeText, Stream.mkString)
            const own = (yield* nodeHost.niceness(nodeHost.pid)) ?? 0
            const [launcherAt = Number.NaN, agentAt] = printed.trim().split(' ').map(Number)
            const furthest = nodeHost.platform === 'darwin' ? 20 : 19
            // A machine that keeps every `node` in its idle class sets the launcher's niceness itself.
            if (!(yield* ProcessStanding.of(nodeHost.pid)).idleClass) assert.strictEqual(launcherAt, Math.min(furthest, own + 5))
            assert.strictEqual(agentAt, Math.max(launcherAt, 10))
          }),
        ),
      probeBudget,
    )
  })
})
