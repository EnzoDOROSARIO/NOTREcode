import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { LaunchPriority } from '../src/index.ts'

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
const probe = ['echo "self $$ $(ps -o nice= -p $$)"', `sh -c 'echo "grandchild $$ $(ps -o nice= -p $$)"'`].join('\n')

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
            assert.strictEqual(self?.nice, 10)
            assert.strictEqual(grandchild?.nice, 10)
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
            assert.strictEqual(ran.exitCode, 0, `the probe exited ${ran.exitCode}: ${ran.lines.join(' | ')}`)
            const seen = reported(ran.lines)
            assert.strictEqual(seen.length, 2, `the probe reported ${seen.length} processes: ${ran.lines.join(' | ')}`)
            assert.deepStrictEqual(
              seen.map(each => each.nice),
              [0, 0],
            )
          }),
        ),
      probeBudget,
    )
  })
})
